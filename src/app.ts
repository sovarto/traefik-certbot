import {
    certificateExists,
    issueCertificate,
    renewCertificate,
    renewCertificates,
    revokeUnknownCertificates
} from './certbot';
import { appConfig, Config, loadConfig } from './config';
import { cleanupCertificatesFolder, deployIfNecessary, updateTraefikConfigIfNecessary } from './deploy';
import logger from './logger';

/**
 * Entry point of the Certbot Manager.
 */
async function main() {
    logger.info('Starting Certbot Manager...');

    const config: Config = loadConfig(appConfig.CONFIG_FILE_PATH);

    for (const [ name, group ] of Object.entries(config.groups)) {
        const exists = await certificateExists(name, group.domains);
        if (exists) {
            logger.info(`Certificate already exists for "${ name }". Attempting renewal...`);
            await renewCertificate(config, name);
        } else {
            logger.info(`Certificate does not exist for "${ name }". Requesting issuance...`);
            await issueCertificate(config, name);
        }
    }

    // What happens here?
    // First, we clean the certificate folder - removes all unknown and outdated certificates - and
    // update the traefik config with all certificates we currently have in our config. This is
    // a no-op if we just requested or renewed one.
    // Then, we give traefik some time to actually reload the config and only then we revoke unknown
    // certificates, to avoid that traefik serves revoked certificates.
    await deployIfNecessary(config);
    await cleanupCertificatesFolder(config);
    setTimeout(async () => {
        await revokeUnknownCertificates(config);
    }, appConfig.TRAEFIK_CONFIG_RELOAD_INTERVAL_SECONDS * 1000);


    // Start renewal loop every 12 hours
    logger.info(
        'Starting the renewal loop. Certificates will be renewed every 12 hours if necessary.');
    setInterval(async () => {
        logger.info('Initiating certificate renewal process...');
        await renewCertificates(config);
        await updateTraefikConfigIfNecessary(config);
    }, 12 * 60 * 60 * 1000);
}

main().catch(error => {
    logger.error(`Unexpected error: ${ (error as Error).message }`);
    process.exit(1);
});
