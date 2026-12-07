import { z } from "zod";

import { SDJWT_LIMITS } from "../constants/sdjwt.constants.js";

export const sdJwtVerifySchema = z
  .object({
    sdJwt: z
      .string()
      .min(1, "sdJwt is required")
      .max(
        SDJWT_LIMITS.MAX_SERIALIZED_BYTES,
        `sdJwt must not exceed ${SDJWT_LIMITS.MAX_SERIALIZED_BYTES} characters`,
      ),
  })
  .strict();

export const sdJwtShareSchema = z
  .object({
    frCentralId: z
      .string()
      .trim()
      .min(1, "frCentralId is required")
      .max(128, "frCentralId must not exceed 128 characters")
      .regex(
        /^[A-Za-z0-9_.-]+$/,
        "frCentralId contains invalid characters",
      ),
    masterCredId: z
      .string()
      .trim()
      .min(1, "masterCredId cannot be empty")
      .max(256, "masterCredId must not exceed 256 characters")
      .optional(),
  })
  .strict();
