import express, { Router } from "express";

import { env } from "../config/jwtkeys.config.js";

import {
  sdJwtShareSchema,
  sdJwtVerifySchema,
} from "../validations/sdjwt.validation.js";

import { verifySdJwt } from "../services/sdjwt-verifier.js";
import { createShareSdJwt } from "../services/sdjwt-share.js";
import {
  getFarmerClaims,
} from "../services/farmer-claims.service.js";

const router = Router();

router.use(
  express.json({
    limit: env.JSON_BODY_LIMIT,
    strict: true,
    type: "application/json",
  }),
);

router.post("/verify", async (req, res, next) => {
  try {
    const parsed =
      sdJwtVerifySchema.safeParse(
        req.body,
      );

    if (!parsed.success) {
      return res.status(400).json({
        error: "Validation failed",
        details:
          parsed.error.flatten(),
      });
    }

    const result =
      await verifySdJwt({
        sdJwt: parsed.data.sdJwt,
      });

    return res.status(200).json({
      valid: result.valid,

      protectedHeader:
        result.protectedHeader,

      payload:
        result.payload,

      disclosedClaims:
        result.disclosedClaims,

      disclosureCount:
        result.disclosures.length,
    });
  } catch (error) {
    next(error);
  }
});

// router.post("/verify", async (req, res, next) => {
//   try {
//     const parsed = sdJwtVerifySchema.safeParse(req.body);

//     if (!parsed.success) {
//       return res
//         .status(400)
//         .json({
//           error: "Validation failed",
//           details: parsed.error.flatten(),
//         });
//     }

//     const result = await verifySdJwt({
//       sdJwt: parsed.data.sdJwt,
//       kbJwt: parsed.data.kbJwt,
//       expectedAudience: parsed.data.audience,
//       expectedNonce: parsed.data.nonce,
//     });

//     return res
//       .status(200)
//       .json({
//         valid: result.valid,
//         protectedHeader: result.protectedHeader,
//         payload: result.payload,

//         disclosedClaims:
//           result.disclosedClaims,

//         disclosureCount:
//           result.disclosures.length,
//         keyBinding: {
//           valid:
//             result.keyBinding.valid,

//           protectedHeader:
//             result.keyBinding.protectedHeader,

//           payload:
//             result.keyBinding.payload,
//         },
//       });
//   } catch (error) {
//     next(error);
//   }
// });

// router.post("/share", async (req, res, next) => {
//   try {
//     const parsed = sdJwtShareSchema.safeParse(req.body);

//     if (!parsed.success) {
//       return res.status(400).json({
//         error: "Validation failed",
//         details: parsed.error.flatten(),
//       });
//     }

//     // Share service yahan call hoga
//     const result = await createShareSdJwt(parsed.data);

//     return res.status(200).json({ sdJwt: result.sdJwt, signedJwt: result.signedJwt, });
//   } catch (error) {
//     next(error);
//   }
// });
router.post(
  "/share",
  async (req, res, next) => {
    try {
      const parsed =
        sdJwtShareSchema.safeParse(
          req.body,
        );

      if (!parsed.success) {
        return res
          .status(400)
          .json({
            error:
              "Validation failed",

            details:
              parsed.error.flatten(),
          });
      }

      // const {
      //   credentialId,
      //   holderJwk,
      //   frCentralId,
      // } = parsed.data;
      const {
frCentralId,
} = parsed.data;

      /*
       * Fetch Farmer, Land and Crop claims
       * directly from ClickHouse.
       */
      const farmerResult =
        await getFarmerClaims(
          frCentralId,
        );
const credentialId =
frCentralId;
      /*
       * Use the generated claims in the
       * existing SD-JWT Share service.
       */
      // const result =
      //   await createShareSdJwt({
      //     credentialId,
      //     holderJwk,

      //     claims:
      //       farmerResult.claims,
      //   });
const result =
await createShareSdJwt({
credentialId,
 
claims:
farmerResult.claims,
});
      return res
        .status(200)
        .json({
          sdJwt:
            result.sdJwt,

          // signedJwt:
          //   result.signedJwt,

          // frCentralId,

          // disclosureCount:
          //   result.disclosures.length,

          // metadata:
          //   farmerResult.metadata,
        });
    } catch (error) {
      next(error);
    }
  },
);
export default router;
