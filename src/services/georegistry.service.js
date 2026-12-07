import {
    env,
    logger,
} from '../config/jwtkeys.config.js';

import {
    AppError,
} from '../middleware/error-handler.js';


const TOKEN_PATH =
    '/authenticate/user/getToken';

const GEOMETRY_PATH =
    '/geoRegistry/getGeometryByVillageAndSurvey';

// Renew the token 5 minutes before it expires.
const TOKEN_REFRESH_MARGIN_SEC = 300;

let cachedToken = null;   // { token, exp }
let tokenRequest = null;  // shared promise, so parallel requests log in only once

// After GeoRegistry fails, skip it for this long, so every /share call
// during an outage doesn't wait for a timeout before answering.
const OUTAGE_COOLDOWN_MS = 60_000;
let unavailableUntil = 0;


function geoRegistryError(message) {
    return new AppError(message, {
        code: 'GEOREGISTRY_UNAVAILABLE',
        httpStatus: 502,
    });
}


export function isGeoRegistryUnavailable(error) {
    return error?.code === 'GEOREGISTRY_UNAVAILABLE';
}


// Read the `exp` claim from the GeoRegistry token without verifying it.
// We only use it to know when to renew; GeoRegistry itself checks validity.
function readJwtExp(token) {
    try {
        const payload = JSON.parse(
            Buffer.from(token.split('.')[1], 'base64url').toString('utf8'),
        );

        return Number.isInteger(payload.exp)
            ? payload.exp
            : null;
    } catch {
        return null;
    }
}


async function postJson(path, body, token) {
    let response;

    try {
        response = await fetch(
            `${env.GEOREGISTRY_BASE_URL}${path}`,
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...(token
                        ? { Authorization: `Bearer ${token}` }
                        : {}),
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(
                    env.GEOREGISTRY_TIMEOUT_MS,
                ),
            },
        );
    } catch (error) {
        // Network error or timeout.
        throw geoRegistryError(
            `GeoRegistry request failed: ${error.name}`,
        );
    }

    let json = null;

    try {
        json = await response.json();
    } catch {
        // Non-JSON body; the status checks in the callers handle it.
    }

    return {
        status: response.status,
        json,
    };
}


async function requestNewToken() {
    const { status, json } = await postJson(
        TOKEN_PATH,
        {
            userName: env.GEOREGISTRY_USERNAME,
            userPassword: env.GEOREGISTRY_PASSWORD,
        },
    );

    const token = json?.data?.token;

    if (
        status !== 200 ||
        typeof token !== 'string' ||
        token.length === 0
    ) {
        throw geoRegistryError(
            `GeoRegistry token request failed (HTTP ${status})`,
        );
    }

    cachedToken = {
        token,
        exp:
            readJwtExp(token) ??
            Math.floor(Date.now() / 1000) + 3600,
    };

    logger.info('GeoRegistry token obtained');

    return token;
}


async function getToken({ forceRefresh = false } = {}) {
    const now = Math.floor(Date.now() / 1000);

    if (
        !forceRefresh &&
        cachedToken &&
        cachedToken.exp - TOKEN_REFRESH_MARGIN_SEC > now
    ) {
        return cachedToken.token;
    }

    tokenRequest ??= requestNewToken().finally(() => {
        tokenRequest = null;
    });

    return tokenRequest;
}


// Calls the GeoRegistry geometry API and returns its `data` array unchanged.
export async function getGeometryByVillageAndSurvey(
    villageLgdCode,
    surveyNumber,
) {
    if (Date.now() < unavailableUntil) {
        throw geoRegistryError(
            'GeoRegistry skipped: recently unavailable',
        );
    }

    try {
        return await fetchGeometry(villageLgdCode, surveyNumber);
    } catch (error) {
        if (isGeoRegistryUnavailable(error)) {
            unavailableUntil = Date.now() + OUTAGE_COOLDOWN_MS;
        }
        throw error;
    }
}


async function fetchGeometry(villageLgdCode, surveyNumber) {
    const body = {
        // The API expects the village code as a number.
        villageLgdCode: Number(villageLgdCode),
        surveyNumber: String(surveyNumber),
    };

    let result = await postJson(
        GEOMETRY_PATH,
        body,
        await getToken(),
    );

    // Token expired or was revoked early: log in again once and retry.
    if (
        result.status === 401 ||
        result.status === 403
    ) {
        result = await postJson(
            GEOMETRY_PATH,
            body,
            await getToken({ forceRefresh: true }),
        );
    }

    // No geometry for this plot. Not an error.
    if (result.status === 404) {
        return [];
    }

    if (
        result.status !== 200 ||
        result.json?.status !== 'success'
    ) {
        throw geoRegistryError(
            `GeoRegistry geometry request failed (HTTP ${result.status})`,
        );
    }

    return Array.isArray(result.json.data)
        ? result.json.data
        : [];
}


// Builds map claims keyed to match the land:
//   land1 -> map1, land2 -> map2, ...
//
// Each GeoRegistry `data` item is used directly as the claim value,
// exactly as the API returned it.
// If one land returns several items: map1, map1_2, map1_3, ...
//
// Never throws because GeoRegistry is down. Returns:
//   maps        - maps fetched successfully
//   failedLands - land names that could not be fetched (retry later)
export async function getLandMaps(claims) {
    const maps = {};
    const failedLands = [];
    let unavailable = false;

    for (const [claimName, land] of Object.entries(claims)) {
        if (!/^land\d+$/.test(claimName)) {
            continue;
        }

        if (
            !land.villageLgdCode ||
            !land.surveyNumber
        ) {
            logger.warn(
                { landRef: claimName },
                'Land has no village LGD code or survey number; skipping map',
            );
            continue;
        }

        // GeoRegistry already failed for an earlier land in this call:
        // don't wait on it again, just mark this land for a later retry.
        if (unavailable) {
            failedLands.push(claimName);
            continue;
        }

        let data;

        try {
            data = await getGeometryByVillageAndSurvey(
                land.villageLgdCode,
                land.surveyNumber,
            );
        } catch (error) {
            if (!isGeoRegistryUnavailable(error)) {
                throw error;
            }

            logger.warn(
                { landRef: claimName, err: error.message },
                'GeoRegistry unavailable; issuing without this map',
            );

            unavailable = true;
            failedLands.push(claimName);
            continue;
        }

        if (data.length === 0) {
            logger.warn(
                {
                    landRef: claimName,
                    villageLgdCode: land.villageLgdCode,
                },
                'No geometry found for land; skipping map',
            );
            continue;
        }

        const mapName = claimName.replace(/^land/, 'map');

        data.forEach((feature, index) => {
            const name = index === 0
                ? mapName
                : `${mapName}_${index + 1}`;

            maps[name] = feature;
        });
    }

    return {
        maps,
        failedLands,
    };
}