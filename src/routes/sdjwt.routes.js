import express, { Router } from 'express';

import {
  getMasterCredential,
  createInitialCredentials,
  getStoredDisclosures,
  getPendingMapLands,
  addMapCredentials,
} from '../services/credential-storage.service.js';

import { env, logger } from '../config/jwtkeys.config.js';

import {
  sdJwtVerifySchema,
  sdJwtShareSchema,
} from '../validations/sdjwt.validation.js';

import { verifySdJwt } from '../services/sdjwt-verifier.js';
import { createShareSdJwt } from '../services/sdjwt-share.js';
import { getFarmerClaims } from '../services/farmer-claims.service.js';
import { getLandMaps } from '../services/georegistry.service.js';

const router = Router();

// Farmers whose missing maps are being fetched right now, so two
// parallel /share calls don't store the same maps twice.
const mapRetriesInProgress = new Set();


// Best effort: if earlier maps could not be fetched (GeoRegistry was down),
// try again and add them. Never fails the /share request.
async function retryPendingMaps(master) {
  if (mapRetriesInProgress.has(master.correlation_id)) {
    return;
  }

  mapRetriesInProgress.add(master.correlation_id);

  try {
    const lands = await getPendingMapLands(master.correlation_id);

    if (!lands) {
      return;
    }

    const { maps, failedLands } = await getLandMaps(lands);

    // GeoRegistry still down for every land: nothing to store, try next time.
    if (
      Object.keys(maps).length === 0 &&
      failedLands.length === Object.keys(lands).length
    ) {
      return;
    }

    await addMapCredentials({
      correlationId: master.correlation_id,
      farmerId: master.farmer_id,
      lands,
      maps,
      stillPendingLands: failedLands,
    });

    logger.info(
      { farmerId: master.farmer_id, added: Object.keys(maps) },
      'Pending land maps added',
    );
  } catch (error) {
    logger.warn(
      { farmerId: master.farmer_id, err: error.message },
      'Retry of pending land maps failed; issuing without them',
    );
  } finally {
    mapRetriesInProgress.delete(master.correlation_id);
  }
}

router.use(
  express.json({
    limit: env.JSON_BODY_LIMIT,
    strict: true,
    type: 'application/json',
  }),
);


router.post('/verify', async (req, res, next) => {
  try {
    const parsed = sdJwtVerifySchema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const result = await verifySdJwt({
      sdJwt: parsed.data.sdJwt,
    });

    return res.status(200).json({
      valid: result.valid,
      protectedHeader: result.protectedHeader,
      payload: result.payload,
      disclosedClaims: result.disclosedClaims,
      disclosureCount: result.disclosures.length,
    });
  } catch (error) {
    next(error);
  }
});


router.post('/share', async (req, res, next) => {
  try {
    const parsed = sdJwtShareSchema.safeParse(req.body);

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Validation failed',
        details: parsed.error.flatten(),
      });
    }

    const { frCentralId } = parsed.data;

    // 1. Check whether a master credential already exists.
    let master = await getMasterCredential(frCentralId);

    // 2. First request: fetch claims and maps, then store credentials.
    if (!master) {
      const farmerResult = await getFarmerClaims(frCentralId);

      // One GeoRegistry call per land. If GeoRegistry is down, the
      // credential is issued without those maps and they are added
      // on a later request (see retryPendingMaps).
      const { maps, failedLands } = await getLandMaps(farmerResult.claims);

      await createInitialCredentials({
        farmerId: frCentralId,
        claims: farmerResult.claims,
        maps,
        pendingMapLands: failedLands,
      });

      // Read the newly created master record.
      master = await getMasterCredential(frCentralId);

      if (!master) {
        throw new Error(
          'Master credential was not found after creation',
        );
      }
    } else {
      // Later request: add any maps that could not be fetched before.
      await retryPendingMaps(master);
    }

    // 3. Read stored disclosures (demographic, land, crop, map)
    //    using the correlation ID.
    const storedDisclosures = await getStoredDisclosures(
      master.correlation_id,
    );

    if (storedDisclosures.length === 0) {
      throw new Error(
        'No stored asset disclosures found for this farmer',
      );
    }

    // 4. Generate SD-JWT with the master credential ID.
    const result = await createShareSdJwt({
      credentialId: master.master_cred_id,
      storedDisclosures,
    });

    return res.status(200).json({
      sdJwt: result.sdJwt,
      masterCredId: master.master_cred_id,
    });
  } catch (error) {
    if (error.code === 'FARMER_NOT_FOUND') {
      return res.status(200).json({
        success: false,
        code: 'FARMER_NOT_FOUND',
        message: error.message,
      });
    }

    next(error);
  }
});

export default router;