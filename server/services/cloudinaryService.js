const cloudinary = require('cloudinary').v2;

function isCloudinaryConfigured() {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
}

function configureCloudinary() {
  if (!isCloudinaryConfigured()) return false;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
  });
  return true;
}

async function uploadToCloudinary(localFilePath, resourceType = 'image') {
  if (!configureCloudinary()) {
    return null;
  }

  const result = await cloudinary.uploader.upload(localFilePath, {
    folder: 'seeshare',
    resource_type: resourceType === 'video' ? 'video' : 'image',
  });

  return {
    url: result.secure_url,
    publicId: result.public_id,
    width: result.width || 0,
    height: result.height || 0,
    bytes: result.bytes || 0,
  };
}

module.exports = {
  isCloudinaryConfigured,
  uploadToCloudinary,
};
