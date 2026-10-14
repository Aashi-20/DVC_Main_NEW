import express from "express";

import {
    getFarmerClaims,
} from "../services/farmer-claims.service.js";

import {
    farmerClaimsSchema,
} from "../validations/farmer.validation.js";

const router =
    express.Router();


router.post(
    "/claims",
    async (req, res, next) => {

        try {

            const parsed =
                farmerClaimsSchema.parse(
                    req.body,
                );

            const result =
                await getFarmerClaims(
                    parsed.frCentralId,
                );

            return res.status(200).json({
                valid: true,
                frCentralId:
                    parsed.frCentralId,

                claims:
                    result.claims,

                metadata:
                    result.metadata,
            });

        } catch (error) {

            next(error);

        }
    },
);

export default router;