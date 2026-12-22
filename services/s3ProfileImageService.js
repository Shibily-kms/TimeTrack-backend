const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const ALLOWED_CONTENT_TYPES = {
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
    'image/png': 'png',
};

const PROFILE_IMAGE_SIZES = ['small', 'medium', 'full', 'original'];
const PRESIGN_EXPIRES_SECONDS = 300; // 5 minutes

const getS3Config = () => {
    const region = (process.env.AWS_S3_REGION || '').trim();
    const bucket = (process.env.AWS_S3_PROFILE_BUCKET || '').trim();
    const accessKeyId = (process.env.AWS_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = (process.env.AWS_SECRET_ACCESS_KEY || '').trim();
    const customBaseUrl = (process.env.AWS_S3_PROFILE_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

    const publicBaseUrl = customBaseUrl || (bucket && region ? `https://${bucket}.s3.${region}.amazonaws.com` : '');

    return {
        region,
        bucket,
        accessKeyId,
        secretAccessKey,
        publicBaseUrl,
        configured: Boolean(region && bucket && accessKeyId && secretAccessKey && publicBaseUrl),
    };
};

let cachedClient = null;
let cachedSignature = '';

const getS3Client = () => {
    const config = getS3Config();
    if (!config.configured) {
        const error = new Error(
            'AWS S3 profile image storage is not configured. Set AWS_S3_REGION, AWS_S3_PROFILE_BUCKET, AWS_ACCESS_KEY_ID, and AWS_SECRET_ACCESS_KEY in TT API/.env.'
        );
        error.statusCode = 503;
        throw error;
    }

    const signature = `${config.region}|${config.accessKeyId}|${config.bucket}`;
    if (!cachedClient || cachedSignature !== signature) {
        cachedClient = new S3Client({
            region: config.region,
            credentials: {
                accessKeyId: config.accessKeyId,
                secretAccessKey: config.secretAccessKey,
            },
            // Prevent SDK v3 from injecting empty CRC32 checksum params into browser presigned PUT URLs
            requestChecksumCalculation: 'WHEN_REQUIRED',
            responseChecksumValidation: 'WHEN_REQUIRED',
        });
        cachedSignature = signature;
    }

    return { client: cachedClient, config };
};

const generateProfileImageUploadUrls = async ({ staffUuid, contentType = 'image/webp' }) => {
    const normalizedType = String(contentType || '').toLowerCase();
    const ext = ALLOWED_CONTENT_TYPES[normalizedType];
    if (!ext) {
        const error = new Error('Unsupported image type. Use WebP, JPEG, or PNG.');
        error.statusCode = 400;
        throw error;
    }

    const safeStaffUuid = String(staffUuid || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeStaffUuid) {
        const error = new Error('Worker UUID is required to generate profile image upload URLs.');
        error.statusCode = 400;
        throw error;
    }

    const { client, config } = getS3Client();
    const timestamp = Date.now();

    const uploads = {};
    await Promise.all(
        PROFILE_IMAGE_SIZES.map(async (size) => {
            const key = `staff-profiles/${safeStaffUuid}/${timestamp}/${size}.${ext}`;
            const command = new PutObjectCommand({
                Bucket: config.bucket,
                Key: key,
                ContentType: normalizedType,
                CacheControl: 'public, max-age=31536000, immutable',
            });

            const upload_url = await getSignedUrl(client, command, {
                expiresIn: PRESIGN_EXPIRES_SECONDS,
            });

            uploads[size] = {
                key,
                upload_url,
                public_url: `${config.publicBaseUrl}/${key}`,
                content_type: normalizedType,
            };
        })
    );

    return {
        uploads,
        expires_in: PRESIGN_EXPIRES_SECONDS,
    };
};

const extractKeyFromUrl = (url, publicBaseUrl) => {
    if (!url || typeof url !== 'string' || !publicBaseUrl) return null;
    const prefix = `${publicBaseUrl}/`;
    if (!url.startsWith(prefix)) return null;
    const key = url.slice(prefix.length).split('?')[0];
    return key.startsWith('staff-profiles/') ? key : null;
};

const isValidProfileImageUrl = (url) => {
    const config = getS3Config();
    if (!url || typeof url !== 'string') return false;
    if (!config.publicBaseUrl) {
        // Fallback safety check if config is missing
        return false;
    }
    return Boolean(extractKeyFromUrl(url, config.publicBaseUrl));
};

const deleteProfileImageObjects = async (profileImage) => {
    if (!profileImage || typeof profileImage !== 'object') return;
    const config = getS3Config();
    if (!config.configured) return;

    const { client } = getS3Client();
    const urls = PROFILE_IMAGE_SIZES.map((size) => profileImage[size]).filter(Boolean);
    const keys = [...new Set(urls.map((url) => extractKeyFromUrl(url, config.publicBaseUrl)).filter(Boolean))];

    await Promise.allSettled(
        keys.map((key) =>
            client.send(
                new DeleteObjectCommand({
                    Bucket: config.bucket,
                    Key: key,
                })
            )
        )
    );
};

module.exports = {
    ALLOWED_CONTENT_TYPES,
    PROFILE_IMAGE_SIZES,
    getS3Config,
    generateProfileImageUploadUrls,
    isValidProfileImageUrl,
    deleteProfileImageObjects,
};
