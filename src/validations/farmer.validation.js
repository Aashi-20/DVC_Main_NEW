import {
    z,
} from 'zod';


export const farmerClaimsSchema =
    z
        .object({
            frCentralId:
                z
                    .string()
                    .trim()
                    .min(
                        1,
                        'frCentralId is required',
                    )
                    .max(
                        128,
                        'frCentralId must not exceed 128 characters',
                    )
                    .regex(
                        /^[A-Za-z0-9_.-]+$/,
                        'frCentralId contains invalid characters',
                    ),
        })
        .strict();