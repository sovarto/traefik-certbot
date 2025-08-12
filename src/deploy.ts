import fs from 'fs/promises';
import * as yaml from 'js-yaml';
import path from 'path';
import { appConfig, Config } from './config';
import logger from './logger';

interface TlsFile {tls: { certificates: { certFile: string, keyFile: string }[] };}

export async function updateTraefikConfigIfNecessary(config: Config) {
    const tlsConfigPath = path.join(appConfig.TRAEFIK_CONFIG_FOLDER, 'tls.yml');
    const certFiles = await fs.readdir(appConfig.CERTIFICATES_TARGET_FOLDER);

    const newTlsFile: TlsFile = { tls: { certificates: [] } };

    for (const [ groupName ] of Object.entries(config.groups)) {
        const fullchainFiles = certFiles.filter(file =>
            file.startsWith('fullchain.') && file.endsWith(`.${ groupName }.pem`));

        if (fullchainFiles.length === 0) {
            logger.warn(`No certificates found for group "${ groupName }".`);
            continue;
        }

        newTlsFile.tls.certificates.push({
            certFile: path.join(appConfig.CERTIFICATES_TARGET_FOLDER, fullchainFiles[0]),
            keyFile: path.join(appConfig.CERTIFICATES_TARGET_FOLDER,
                fullchainFiles[0].replace(/^fullchain/, 'privkey'))
        });
    }
    let existingTlsFile: TlsFile | undefined = undefined;
    try {
        existingTlsFile = yaml.load(await fs.readFile(tlsConfigPath, 'utf-8')) as TlsFile;
    } catch {
    }
    if (!existingTlsFile || newTlsFile.tls.certificates.some(x =>
        existingTlsFile?.tls.certificates.every(y =>
        y.certFile !== x.certFile || y.keyFile !== x.keyFile))) {

        await fs.writeFile(tlsConfigPath,
            `# Last update ${ new Date().toISOString() }\n${ yaml.dump(newTlsFile) }`);
        logger.info(`Updated ${ tlsConfigPath }`);
    } else {
        logger.info(`${ tlsConfigPath } is already up-to-date`);
    }
}

/**
 * Deploys certificates by copying them and updating tls.yml.
 * Only includes the latest certificate per group.
 * @param certNames Array of certificate names that have been renewed or issued.
 * @param config The application configuration.
 */
export async function deploy(certNames: string[], config: Config): Promise<void> {
    logger.info('Starting deployment of certificates.');

    const dateStamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 15);
    const certificatesDir = appConfig.CERTIFICATES_TARGET_FOLDER;

    try {
        if (certNames.length > 0) {
            await copyCertificates(certNames, certificatesDir, dateStamp);
        }
        await cleanupCertificatesFolder(config);
        await updateTraefikConfigIfNecessary(config);

        logger.info('Deployment of certificates completed.');
    } catch (error: any) {
        logger.error(`Deployment process failed: ${ error.message }`);
    }
}

async function copyCertificates(certNames: string[], targetDir: string, dateStamp: string) {
    await fs.mkdir(targetDir, { recursive: true });

    for (const certName of certNames) {
        const certSourcePath = `/etc/letsencrypt/live/${ certName }/fullchain.pem`;
        const keySourcePath = `/etc/letsencrypt/live/${ certName }/privkey.pem`;

        const destCertPath = path.join(targetDir, `fullchain.${ dateStamp }.${ certName }.pem`);
        const destKeyPath = path.join(targetDir, `privkey.${ dateStamp }.${ certName }.pem`);

        try {
            await fs.copyFile(certSourcePath, destCertPath);
            await fs.copyFile(keySourcePath, destKeyPath);
            logger.info(`Copied certificates for "${ certName }".`);
        } catch (error: any) {
            logger.error(`Failed to copy certificates for "${ certName }": ${ error.message }`);
        }
    }
}

export async function cleanupCertificatesFolder(config: Config) {
    const certFiles = await fs.readdir(appConfig.CERTIFICATES_TARGET_FOLDER);
    const fullchainFiles = certFiles.filter(file =>
        file.startsWith('fullchain.') && file.endsWith('.pem')).map(x => {
        const match = x.match(/^fullchain\.(\d{8}T\d{6})\.(.+)\.pem$/);
        return match ? { date: match[1]!, certificateName: match[2]!, file: x } : null;
    }).filter(x => !!x);

    const knownCertificateNames = Object.keys(config.groups);

    const certificatesToKeep = Object.values(fullchainFiles.reduce<Record<string, {
        date: string,
        file: string
    }>>((acc, curr) => {
        if (!knownCertificateNames.includes(curr.certificateName)) {
            return acc;
        }

        const existing = acc[curr.certificateName];
        if (!existing || existing.date < curr.date) {
            acc[curr.certificateName] = curr;
        }
        return acc;
    }, {})).map(x => x.file);

    for (const certificateToDelete of
        fullchainFiles.filter(x => !certificatesToKeep.includes(x.file))) {
        await fs.rm(path.join(appConfig.CERTIFICATES_TARGET_FOLDER, certificateToDelete.file));
        await fs.rm(path.join(appConfig.CERTIFICATES_TARGET_FOLDER,
            certificateToDelete.file.replace(/^fullchain/, 'privkey')));
    }
}
/**
 * Compares certificates in tls.yml with live certificates and deploys if differences are found.
 * @param config The application configuration.
 */
export async function deployIfNecessary(config: Config): Promise<void> {
    const tlsConfigPath = path.join(appConfig.TRAEFIK_CONFIG_FOLDER, 'tls.yml');
    let tlsFile: TlsFile;
    try {
        tlsFile = yaml.load(await fs.readFile(tlsConfigPath, 'utf-8')) as TlsFile;
    } catch {
        logger.warn(`Could not read or parse ${tlsConfigPath}. Skipping deployment check.`);
        return;
    }
    const certNamesToDeploy: string[] = [];
    for (const entry of tlsFile.tls.certificates) {
        const certFile = entry.certFile;
        const keyFile = entry.keyFile;
        const match = certFile.match(/fullchain\.[^.]+\.([^.]+)\.pem$/);
        if (!match) {
            logger.warn(`Could not extract certificate name from ${certFile}`);
            continue;
        }
        const certName = match[1];
        const liveCertPath = `/etc/letsencrypt/live/${certName}/fullchain.pem`;
        const liveKeyPath = `/etc/letsencrypt/live/${certName}/privkey.pem`;
        let needsDeploy = false;
        try {
            const [existingCert, liveCert] = await Promise.all([
                fs.readFile(certFile),
                fs.readFile(liveCertPath)
            ]);
            if (!existingCert.equals(liveCert)) {
                needsDeploy = true;
            }
        } catch {
            needsDeploy = true;
        }
        try {
            const [existingKey, liveKey] = await Promise.all([
                fs.readFile(keyFile),
                fs.readFile(liveKeyPath)
            ]);
            if (!existingKey.equals(liveKey)) {
                needsDeploy = true;
            }
        } catch {
            needsDeploy = true;
        }
        if (needsDeploy) {
            certNamesToDeploy.push(certName);
        }
    }
    if (certNamesToDeploy.length > 0) {
        logger.info(`Incomplete certificate deployments detected for: ${certNamesToDeploy.join(', ')}. Deploying.`);
        await deploy(certNamesToDeploy, config);
    } else {
        logger.info('No incomplete certificate deployments detected. Deployment not necessary.');
    }
}
