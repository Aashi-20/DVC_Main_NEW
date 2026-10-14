import {
    createClient,
} from '@clickhouse/client';


function getRequiredEnvironmentVariable(name) {
    const value = process.env[name];

    if (
        typeof value !== 'string' ||
        value.trim().length === 0
    ) {
        throw new Error(
            `Missing required environment variable: ${name}`,
        );
    }

    return value.trim();
}


const clickHouseUrl =
    getRequiredEnvironmentVariable(
        'CLICKHOUSE_URL',
    );

const clickHouseDatabase =
    process.env.CLICKHOUSE_DATABASE?.trim() ||
    'dpe_db';

const clickHouseUsername =
    process.env.CLICKHOUSE_USERNAME?.trim() ||
    'default';

const clickHousePassword =
    process.env.CLICKHOUSE_PASSWORD || '';

const requestTimeout =
    Number.parseInt(
        process.env.CLICKHOUSE_REQUEST_TIMEOUT_MS ||
        '30000',
        10,
    );

if (
    !Number.isInteger(requestTimeout) ||
    requestTimeout <= 0
) {
    throw new Error(
        'CLICKHOUSE_REQUEST_TIMEOUT_MS must be a positive integer',
    );
}


export const clickHouseClient =
    createClient({
        url: clickHouseUrl,

        database:
            clickHouseDatabase,

        username:
            clickHouseUsername,

        password:
            clickHousePassword,

        request_timeout:
            requestTimeout,

        keep_alive: {
            enabled: true,
        },
    });


export async function checkClickHouseConnection() {
    const result =
        await clickHouseClient.ping();

    if (!result.success) {
        throw new Error(
            'Unable to connect to ClickHouse',
        );
    }

    return result;
}


export async function closeClickHouseConnection() {
    await clickHouseClient.close();
}