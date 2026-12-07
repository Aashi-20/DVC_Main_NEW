import express, { Router } from 'express';

import {
  getMasterCredential,
  createInitialCredentials,
  getStoredDisclosures,
} from '../services/credential-storage.service.js';

import { env } from '../config/jwtkeys.config.js';

import {
  sdJwtVerifySchema,
  sdJwtShareSchema,
} from '../validations/sdjwt.validation.js';

import { verifySdJwt } from '../services/sdjwt-verifier.js';
import { createShareSdJwt } from '../services/sdjwt-share.js';
import { getFarmerClaims } from '../services/farmer-claims.service.js';
import { getLandMaps } from '../services/georegistry.service.js';

const router = Router();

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

      // One GeoRegistry call per land. Only happens on the first request;
      // later requests reuse the stored map disclosures.
      const maps = await getLandMaps(farmerResult.claims);

      await createInitialCredentials({
        farmerId: frCentralId,
        claims: farmerResult.claims,
        maps,
      });

      // Read the newly created master record.
      master = await getMasterCredential(frCentralId);

      if (!master) {
        throw new Error(
          'Master credential was not found after creation',
        );
      }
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
