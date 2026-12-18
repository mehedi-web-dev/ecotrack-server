const cloudinary = require('cloudinary').v2;

let configured = false;

/**
 * Configures and returns Cloudinary v2 SDK using environment variables.
 */
function getCloudinaryClient() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error('Cloudinary environment variables are not configured');
  }

  if (!configured) {
    cloudinary.config({
      cloud_name: cloudName,
      api_key: apiKey,
      api_secret: apiSecret,
      secure: true,
    });
    configured = true;
  }

  return cloudinary;
}

/**
 * Uploads an in-memory image buffer to Cloudinary using upload_stream.
 */
function uploadImageBuffer(buffer, options) {
  const client = getCloudinaryClient();

  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(options, (error, result) => {
      if (error) {
        return reject(error);
      }
      return resolve(result);
    });

    stream.end(buffer);
  });
}

module.exports = {
  getCloudinaryClient,
  uploadImageBuffer,
};
