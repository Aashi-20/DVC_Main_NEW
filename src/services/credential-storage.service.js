import crypto from 'node:crypto';

import {
    clickHouseClient,
} from '../config/clickhouse.config.js';

import {
    createDisclosure,
} from './disclosure.js';


const MASTER_TABLE = 'dpe_db.master_credentials';
const ASSET_TABLE = 'dpe_db.asset_credentials';
const REVOKED_TABLE = 'dpe_db.revoked_credentials';

// Marker rows in asset_credentials. They are not disclosures and never
// go into an SD-JWT. They record that some land maps could not be fetched
// (GeoRegistry was down) and are still to be added.
const MAP_PENDING = 'map_pending';
const MAP_DONE = 'map_done';
const MARKER_TYPES = new Set([MAP_PENDING, MAP_DONE]);


async function insertRow(table, row) {
    await clickHouseClient.insert({
        table,
        values: [row],
        format: 'JSONEachRow',
    });
}


export async function getMasterCredential(farmerId) {
    const result = await clickHouseClient.query({
        query: `
            SELECT
                correlation_id,
                farmer_id,
                master_cred_id,
                created_ts,
                updated_ts
            FROM ${MASTER_TABLE}
            WHERE farmer_id = {farmerId:String}
            ORDER BY updated_ts DESC
            LIMIT 1
        `,
        query_params: { farmerId },
        format: 'JSONEachRow',
    });

    const rows = await result.json();

    return rows[0] ?? null;
}


export async function insertMasterCredential({
    correlationId,
    farmerId,
    masterCredId,
}) {
    await insertRow(MASTER_TABLE, {
        correlation_id: correlationId,
        farmer_id: farmerId,
        master_cred_id: masterCredId,
    });
}


export async function getActiveAssetCredentials(correlationId) {
    const result = await clickHouseClient.query({
        query: `
            SELECT
                correlation_id,
                cred_type,
                asset_id,
                cred_id,
                created_ts,
                cred_json
            FROM ${ASSET_TABLE}
            WHERE correlation_id = {correlationId:String}
            ORDER BY created_ts ASC
        `,
        query_params: {
            correlationId,
        },
        format: 'JSONEachRow',
    });

    return result.json();
}


export async function insertAssetCredential({
    correlationId,
    credType,
    assetId,
    credId,
    credJson,
}) {
    await insertRow(ASSET_TABLE, {
        correlation_id: correlationId,
        cred_type: credType,
        asset_id: assetId,
        cred_id: credId,
        cred_json: JSON.stringify(credJson),
    });
}


// Creates one asset (land, crop or map) with a generated UUID
// and a stored disclosure.
async function createAsset({
    correlationId,
    credType,
    claimName,
    claimValue,
    assetId,
}) {
    if (
        assetId === undefined ||
        assetId === null ||
        String(assetId) === ''
    ) {
        throw new Error(
            `Missing assetId for ${credType} asset "${claimName}"`,
        );
    }

    const credId = crypto.randomUUID();

    // Keep the generated credential ID inside the asset JSON as well.
    const assetValue = {
        ...claimValue,
        credId,
    };

    const disclosure = createDisclosure(
        claimName,
        assetValue,
    );

    const disclosureArray = [
        disclosure.salt,
        disclosure.name,
        disclosure.value,
    ];

    await insertAssetCredential({
        correlationId,
        credType,
        assetId: String(assetId),
        credId,
        credJson: disclosureArray,
    });

    return {
        credId,
        credType,
        assetId: String(assetId),
        disclosureArray,
    };
}


// Stores all demographic fields as one asset,
// with a separate disclosure for every field.
async function createDemographicAsset({
    correlationId,
    farmerId,
    demographicClaims,
}) {
    const credId = crypto.randomUUID();

    const disclosures = Object.entries(demographicClaims).map(
        ([claimName, claimValue]) => {
            const disclosure = createDisclosure(
                claimName,
                claimValue,
            );

            return [
                disclosure.salt,
                disclosure.name,
                disclosure.value,
            ];
        },
    );

    const credJson = {
        credId,
        disclosures,
    };

    await insertAssetCredential({
        correlationId,
        credType: 'demographic',
        assetId: farmerId,
        credId,
        credJson,
    });

    return {
        credId,
        credType: 'demographic',
    };
}


async function insertMarker({
    correlationId,
    credType,
    assetId,
    value,
}) {
    await insertAssetCredential({
        correlationId,
        credType,
        assetId: String(assetId),
        credId: crypto.randomUUID(),
        credJson: value,
    });
}


// Stores each map as an independent asset.
// The value is the GeoRegistry data item, unchanged.
async function storeMapAssets({
    correlationId,
    claims,
    maps,
}) {
    const created = [];

    for (const [claimName, mapValue] of Object.entries(maps)) {
        const match = /^map(\d+)(?:_\d+)?$/.exec(claimName);

        if (!match) {
            continue;
        }

        // map1 / map1_2 belong to land1.
        const land = claims[`land${match[1]}`] ?? {};

        const assetId =
            land.farmId ??
            `${mapValue.village_lgd_code}|${mapValue.survey_number}`;

        const asset = await createAsset({
            correlationId,
            credType: 'map',
            claimName,
            claimValue: { ...mapValue },
            assetId,
        });

        created.push(asset);
    }

    return created;
}


// Creates the initial master, demographic, land, crop and map
// credentials for a farmer.
export async function createInitialCredentials({
    farmerId,
    claims,
    maps = {},
    pendingMapLands = [],
}) {
    const correlationId = crypto.randomUUID();
    const masterCredId = crypto.randomUUID();
    const createdAssets = [];

    // Collect demographic fields, excluding nested land/crop assets.
    const demographicClaims = Object.fromEntries(
        Object.entries(claims).filter(
            ([key]) =>
                key !== 'credId' &&
                !/^land\d+$/.test(key) &&
                !/^crop\d+$/.test(key),
        ),
    );

    // Store all demographic fields as one asset.
    const demographicAsset = await createDemographicAsset({
        correlationId,
        farmerId,
        demographicClaims,
    });

    createdAssets.push(demographicAsset);

    // Store each land as an independent asset.
    for (const [claimName, claimValue] of Object.entries(claims)) {
        if (!/^land\d+$/.test(claimName)) {
            continue;
        }

        const assetId = String(
            claimValue.farmerLandOwnershipRegistryId,
        );

        const asset = await createAsset({
            correlationId,
            credType: 'land',
            claimName,
            claimValue: { ...claimValue },
            assetId,
        });

        createdAssets.push(asset);
    }

    // Store each crop as an independent asset.
    for (const [claimName, claimValue] of Object.entries(claims)) {
        if (!/^crop\d+$/.test(claimName)) {
            continue;
        }

        const assetId = String(claimValue.csPrimaryId);

        const asset = await createAsset({
            correlationId,
            credType: 'crop',
            claimName,
            claimValue: { ...claimValue },
            assetId,
        });

        createdAssets.push(asset);
    }

    // Store each land map as an independent asset.
    const mapAssets = await storeMapAssets({
        correlationId,
        claims,
        maps,
    });

    createdAssets.push(...mapAssets);

    // Some maps could not be fetched: remember which lands still need one.
    if (pendingMapLands.length > 0) {
        await insertMarker({
            correlationId,
            credType: MAP_PENDING,
            assetId: farmerId,
            value: { lands: pendingMapLands },
        });
    }

    // Store the master record LAST. If anything above fails, no master
    // row exists, and the next /share call starts over cleanly.
    await insertMasterCredential({
        correlationId,
        farmerId,
        masterCredId,
    });

    return {
        correlationId,
        masterCredId,
        assets: createdAssets,
    };
}


// Reads disclosures exactly as stored, preserving their original salts.
// Map assets are stored the same way as land and crop assets
// (one disclosure per row), so they need no special handling here.
export async function getStoredDisclosures(correlationId) {
    const assets = await getActiveAssetCredentials(correlationId);
    const allDisclosures = [];

    for (const asset of assets) {
        // Marker rows are bookkeeping, not disclosures.
        if (MARKER_TYPES.has(asset.cred_type)) {
            continue;
        }

        let storedValue;

        try {
            storedValue = JSON.parse(asset.cred_json);
        } catch {
            throw new Error(
                `Invalid cred_json for asset ${asset.cred_id}`,
            );
        }

        // Demographic: one database row containing multiple disclosures.
        if (asset.cred_type === 'demographic') {
            if (
                !storedValue ||
                typeof storedValue !== 'object' ||
                Array.isArray(storedValue) ||
                !Array.isArray(storedValue.disclosures)
            ) {
                throw new Error(
                    `Invalid demographic credential JSON for asset ${asset.cred_id}`,
                );
            }

            if (storedValue.credId !== asset.cred_id) {
                throw new Error(
                    `Demographic credId mismatch for asset ${asset.cred_id}`,
                );
            }

            for (const disclosure of storedValue.disclosures) {
                if (
                    !Array.isArray(disclosure) ||
                    disclosure.length !== 3
                ) {
                    throw new Error(
                        `Invalid demographic disclosure for asset ${asset.cred_id}`,
                    );
                }

                allDisclosures.push(disclosure);
            }

            continue;
        }

        // Land, crop and map: one disclosure per database row.
        if (
            !Array.isArray(storedValue) ||
            storedValue.length !== 3
        ) {
            throw new Error(
                `Invalid disclosure array for asset ${asset.cred_id}`,
            );
        }

        const claimValue = storedValue[2];

        if (
            !claimValue ||
            typeof claimValue !== 'object' ||
            Array.isArray(claimValue) ||
            claimValue.credId !== asset.cred_id
        ) {
            throw new Error(
                `Credential ID mismatch for asset ${asset.cred_id}`,
            );
        }

        allDisclosures.push(storedValue);
    }

    return allDisclosures;
}


// Returns the lands whose maps are still missing for this credential,
// as { land1: {...}, land3: {...} }, or null if nothing is pending.
export async function getPendingMapLands(correlationId) {
    const assets = await getActiveAssetCredentials(correlationId);

    const pendingRows = assets.filter(
        (asset) => asset.cred_type === MAP_PENDING,
    );

    if (pendingRows.length === 0) {
        return null;
    }

    // A map_done row newer than the latest map_pending row means
    // the earlier retry already finished.
    const latestPending = pendingRows.at(-1);
    const doneAfter = assets.some(
        (asset) =>
            asset.cred_type === MAP_DONE &&
            asset.created_ts >= latestPending.created_ts,
    );

    if (doneAfter) {
        return null;
    }

    let pendingNames;

    try {
        pendingNames = JSON.parse(latestPending.cred_json).lands ?? [];
    } catch {
        return null;
    }

    const lands = {};

    for (const asset of assets) {
        if (asset.cred_type !== 'land') {
            continue;
        }

        let stored;

        try {
            stored = JSON.parse(asset.cred_json);
        } catch {
            continue;
        }

        const [, claimName, value] = stored;

        if (pendingNames.includes(claimName)) {
            lands[claimName] = value;
        }
    }

    return Object.keys(lands).length > 0
        ? lands
        : null;
}


// Adds maps fetched on a retry to an existing credential.
// Existing disclosures (and their salts) are not touched.
export async function addMapCredentials({
    correlationId,
    farmerId,
    lands,
    maps,
    stillPendingLands = [],
}) {
    await storeMapAssets({
        correlationId,
        claims: lands,
        maps,
    });

    if (stillPendingLands.length > 0) {
        // Some lands failed again: replace the pending list.
        await insertMarker({
            correlationId,
            credType: MAP_PENDING,
            assetId: farmerId,
            value: { lands: stillPendingLands },
        });
        return;
    }

    await insertMarker({
        correlationId,
        credType: MAP_DONE,
        assetId: farmerId,
        value: {},
    });
}


export async function revokeAssetCredential({
    correlationId,
    credType,
    credId,
}) {
    const result = await clickHouseClient.query({
        query: `
            SELECT
                correlation_id,
                cred_type,
                cred_id,
                created_ts,
                cred_json
            FROM ${ASSET_TABLE}
            WHERE correlation_id = {correlationId:String}
              AND cred_type = {credType:String}
              AND cred_id = {credId:String}
            LIMIT 1
        `,
        query_params: {
            correlationId,
            credType,
            credId,
        },
        format: 'JSONEachRow',
    });

    const rows = await result.json();
    const asset = rows[0];

    if (!asset) {
        return false;
    }

    await insertRow(REVOKED_TABLE, {
        correlation_id: asset.correlation_id,
        cred_type: asset.cred_type,
        cred_id: asset.cred_id,
        created_ts: asset.created_ts,
        cred_json: asset.cred_json,
    });

    return true;
}