import {
    clickHouseClient,
} from '../config/clickhouse.config.js';


const FARMER_QUERY = `
    SELECT
        fr_central_id,
        farmer_name_eng,
        identifier_name_eng,
        gender,
        farmer_dob,
        age,
        farmer_category,

        total_ownership_area,
        plot_state_name,
        plot_state_lgd_code,
        plot_district_name,
        plot_district_lgd_code,
        plot_sub_district_name,
        plot_sub_district_lgd_code,
        plot_village_name,
        plot_village_lgd_code,
        survey_number,

        season,
        year,
        crop_class_id,
        crop_code,
        central_crop_name,
        area,
        land_irrigation_source,
        land_irrigation_type,
        irrigated_area,
        unirrigated_area

    FROM dpe_db.farmer_crop_mv_dist

    WHERE fr_central_id =
        {frCentralId:String}

    ORDER BY
        plot_village_lgd_code,
        survey_number,
        year,
        season,
        crop_code
`;


function isMissingValue(value) {
    return (
        value === null ||
        value === undefined ||
        (
            typeof value === 'string' &&
            value.trim().length === 0
        )
    );
}


function removeMissingValues(object) {
    return Object.fromEntries(
        Object.entries(object).filter(
            ([, value]) =>
                !isMissingValue(value),
        ),
    );
}


function normaliseString(value) {
    if (isMissingValue(value)) {
        return null;
    }

    return String(value).trim();
}


function normaliseDate(value) {
    const stringValue =
        normaliseString(value);

    if (!stringValue) {
        return null;
    }

    /*
     * Current database value may look like:
     *
     * 2008-08-12 00:00:00
     *
     * Only the date portion is needed in claims.
     */
    return stringValue.split(' ')[0];
}


function normaliseCode(value) {
    if (isMissingValue(value)) {
        return null;
    }

    /*
     * LGD codes and identifier-like values are returned
     * as strings to avoid accidental numeric conversion.
     */
    return String(value).trim();
}


function createLandKey(row) {
    const villageLgdCode =
        normaliseCode(
            row.plot_village_lgd_code,
        );

    const surveyNumber =
        normaliseString(
            row.survey_number,
        );

    if (
        !villageLgdCode ||
        !surveyNumber
    ) {
        return null;
    }

    return [
        villageLgdCode,
        surveyNumber,
    ].join('|');
}


function createCropKey(row) {
    const villageLgdCode =
        normaliseCode(
            row.plot_village_lgd_code,
        );

    const surveyNumber =
        normaliseString(
            row.survey_number,
        );

    const year =
        normaliseString(
            row.year,
        );

    const season =
        normaliseString(
            row.season,
        );

    const cropCode =
        normaliseString(
            row.crop_code,
        );

    if (
        !villageLgdCode ||
        !surveyNumber ||
        !year ||
        !season ||
        !cropCode
    ) {
        return null;
    }

    /*
     * A crop is considered unique by:
     *
     * village LGD code
     * + survey number
     * + year
     * + season
     * + crop code
     *
     * Including year prevents the same crop for a later
     * agricultural year from being treated as a duplicate.
     */
    return [
        villageLgdCode,
        surveyNumber,
        year,
        season,
        cropCode,
    ].join('|');
}


function buildFarmerClaims(row) {
    return removeMissingValues({
        frCentralId:
            normaliseString(
                row.fr_central_id,
            ),

        farmerNameEng:
            normaliseString(
                row.farmer_name_eng,
            ),

        identifierNameEng:
            normaliseString(
                row.identifier_name_eng,
            ),

        gender:
            normaliseString(
                row.gender,
            ),

        farmerDob:
            normaliseDate(
                row.farmer_dob,
            ),

        age:
            row.age,

        farmerCategory:
            normaliseString(
                row.farmer_category,
            ),
    });
}


function buildLandClaim(row) {
    return removeMissingValues({
        totalOwnershipArea:
            row.total_ownership_area,

        stateName:
            normaliseString(
                row.plot_state_name,
            ),

        stateLgdCode:
            normaliseCode(
                row.plot_state_lgd_code,
            ),

        districtName:
            normaliseString(
                row.plot_district_name,
            ),

        districtLgdCode:
            normaliseCode(
                row.plot_district_lgd_code,
            ),

        subDistrictName:
            normaliseString(
                row.plot_sub_district_name,
            ),

        subDistrictLgdCode:
            normaliseCode(
                row.plot_sub_district_lgd_code,
            ),

        villageName:
            normaliseString(
                row.plot_village_name,
            ),

        villageLgdCode:
            normaliseCode(
                row.plot_village_lgd_code,
            ),

        surveyNumber:
            normaliseString(
                row.survey_number,
            ),
    });
}


function buildCropClaim(row) {
    return removeMissingValues({
        /*
         * These fields link the crop back to its land.
         */
        villageLgdCode:
            normaliseCode(
                row.plot_village_lgd_code,
            ),

        surveyNumber:
            normaliseString(
                row.survey_number,
            ),

        season:
            normaliseString(
                row.season,
            ),

        year:
            normaliseString(
                row.year,
            ),

        cropClassId:
            row.crop_class_id,

        cropCode:
            normaliseString(
                row.crop_code,
            ),

        centralCropName:
            normaliseString(
                row.central_crop_name,
            ),

        area:
            row.area,

        landIrrigationSource:
            normaliseString(
                row.land_irrigation_source,
            ),

        landIrrigationType:
            normaliseString(
                row.land_irrigation_type,
            ),

        irrigatedArea:
            row.irrigated_area,

        unirrigatedArea:
            row.unirrigated_area,
    });
}


function buildClaimsFromRows(rows) {
    if (
        !Array.isArray(rows) ||
        rows.length === 0
    ) {
        return null;
    }

    const firstRow =
        rows[0];

    const claims =
        buildFarmerClaims(
            firstRow,
        );

    const landsByKey =
        new Map();

    const cropsByKey =
        new Map();

    for (const row of rows) {
        const landKey =
            createLandKey(row);

        if (
            landKey &&
            !landsByKey.has(landKey)
        ) {
            landsByKey.set(
                landKey,
                buildLandClaim(row),
            );
        }

        const cropKey =
            createCropKey(row);

        /*
         * Rows with an empty crop code are not treated
         * as crop records.
         *
         * They may represent a land/season entry for
         * which no crop was recorded.
         */
        if (
            cropKey &&
            !cropsByKey.has(cropKey)
        ) {
            cropsByKey.set(
                cropKey,
                buildCropClaim(row),
            );
        }
    }

    let landNumber = 1;

    for (
        const land of
        landsByKey.values()
    ) {
        claims[`land${landNumber}`] =
            land;

        landNumber += 1;
    }

    let cropNumber = 1;

    for (
        const crop of
        cropsByKey.values()
    ) {
        claims[`crop${cropNumber}`] =
            crop;

        cropNumber += 1;
    }

    return Object.freeze(claims);
}


export async function fetchFarmerRows(
    frCentralId,
) {
    if (
        typeof frCentralId !== 'string' ||
        frCentralId.trim().length === 0
    ) {
        throw new TypeError(
            'frCentralId must be a non-empty string',
        );
    }

    const resultSet =
        await clickHouseClient.query({
            query:
                FARMER_QUERY,

            format:
                'JSONEachRow',

            query_params: {
                frCentralId:
                    frCentralId.trim(),
            },

            clickhouse_settings: {
                readonly: 1,
            },
        });

    return resultSet.json();
}


export async function getFarmerClaims(
    frCentralId,
) {
    const rows =
        await fetchFarmerRows(
            frCentralId,
        );

    const claims =
        buildClaimsFromRows(
            rows,
        );

    if (!claims) {
        const error =
            new Error(
                `No farmer data found for frCentralId: ${frCentralId}`,
            );

        error.statusCode = 404;
        error.code =
            'FARMER_NOT_FOUND';

        throw error;
    }

    return Object.freeze({
        claims,

        metadata: Object.freeze({
            source:
                'dpe_db.farmer_crop_mv_dist',

            rowCount:
                rows.length,

            landCount:
                Object.keys(claims)
                    .filter(
                        (key) =>
                            /^land\d+$/.test(key),
                    )
                    .length,

            cropCount:
                Object.keys(claims)
                    .filter(
                        (key) =>
                            /^crop\d+$/.test(key),
                    )
                    .length,
        }),
    });
}