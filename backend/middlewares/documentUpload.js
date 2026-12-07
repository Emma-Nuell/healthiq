import multer from "multer";
import { v2 as cloudinary } from "cloudinary";
import streamifier from "streamifier";
import path from "path";

// Lazy Cloudinary configuration — runs once on first use,
// after dotenv has loaded the env vars in index.js
let configured = false;
const ensureConfigured = () => {
  if (!configured) {
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });
    configured = true;
  }
};

// Configure multer memory storage (we'll use memory storage for Cloudinary)
const storage = multer.memoryStorage();

// File filter for documents
const documentFilter = (req, file, cb) => {
  // Accept images and PDFs
  const allowedMimeTypes = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/gif",
    "image/webp",
    "application/pdf",
  ];

  if (!allowedMimeTypes.includes(file.mimetype)) {
    req.fileValidationError =
      "Only image files (JPEG, PNG, GIF, WEBP) and PDF files are allowed!";
    return cb(
      new Error(
        "Only image files (JPEG, PNG, GIF, WEBP) and PDF files are allowed!",
      ),
      false,
    );
  }

  // Check file size (10MB limit for documents)
  if (file.size > 10 * 1024 * 1024) {
    req.fileValidationError = "File too large. Maximum size is 10MB.";
    return cb(new Error("File too large. Maximum size is 10MB."), false);
  }

  cb(null, true);
};

// Configure multer for document uploads
const uploadDocument = multer({
  storage: storage,
  fileFilter: documentFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit for documents
  },
});

// Middleware for single document upload
export const uploadSingleDocument = uploadDocument.single("document");

// Middleware for multiple document uploads with specific field names
export const uploadMultipleDocuments = uploadDocument.fields([
  { name: "studentId", maxCount: 1 },
  { name: "roomAllocation", maxCount: 1 },
  { name: "portfolio", maxCount: 10 },
  { name: "additionalDocuments", maxCount: 5 },
]);

// Middleware for general document uploads (any field name)
export const uploadAnyDocuments = uploadDocument.any();

// Custom error handler for document upload errors
export const handleDocumentUploadErrors = (err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        error: "File too large. Maximum size is 10MB.",
      });
    }
    if (err.code === "LIMIT_FILE_COUNT") {
      return res.status(400).json({
        success: false,
        error: "Too many files. Please check the maximum allowed.",
      });
    }
    if (err.code === "LIMIT_UNEXPECTED_FILE") {
      return res.status(400).json({
        success: false,
        error: "Unexpected field name. Please check your form fields.",
      });
    }
    return res.status(400).json({
      success: false,
      error: err.message,
    });
  } else if (err) {
    return res.status(400).json({
      success: false,
      error: err.message,
    });
  }
  next();
};

// Helper function to determine document type folder
const getDocumentFolder = (documentType, sellerId) => {
  const baseFolder = `abuad/sellers/${sellerId}`;

  const folders = {
    studentId: `${baseFolder}/verification/student-id`,
    roomAllocation: `${baseFolder}/verification/room`,
    portfolio: `${baseFolder}/portfolio`,
    additionalDocuments: `${baseFolder}/additional`,
  };

  return folders[documentType] || `${baseFolder}/misc`;
};

// Helper function to upload document to Cloudinary
export const uploadDocumentToCloudinary = async (
  file,
  documentType,
  sellerId,
) => {
  try {
    ensureConfigured();
    const folder = getDocumentFolder(documentType, sellerId);

    // Determine resource type
    const isPdf = file.mimetype === "application/pdf";
    const resourceType = isPdf ? "image" : "image";

    return new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: folder,
          resource_type: "auto",
          public_id: `${documentType}_${Date.now()}`,
          ...(file.mimetype.startsWith("image/") && {
            transformation: [
              { width: 1200, crop: "limit" },
              { quality: "auto" },
            ],
          }),
        },
        (error, result) => {
          if (error) reject(error);
          else
            resolve({
              url: result.secure_url,
              publicId: result.public_id,
              resourceType: resourceType,
              format: result.format,
              size: result.bytes,
              originalName: file.originalname,
            });
        },
      );

      streamifier.createReadStream(file.buffer).pipe(uploadStream);
    });
  } catch (error) {
    console.error("Error uploading document to Cloudinary:", error);
    throw error;
  }
};

// Helper function to upload multiple documents
export const uploadMultipleDocumentsToCloudinary = async (
  files,
  documentType,
  sellerId,
) => {
  if (!files || files.length === 0) return [];

  const uploadPromises = files.map((file) =>
    uploadDocumentToCloudinary(file, documentType, sellerId),
  );

  return Promise.all(uploadPromises);
};

// Helper function to delete document from Cloudinary
export const deleteDocumentFromCloudinary = async (publicId) => {
  try {
    if (!publicId) return false;
    ensureConfigured();

    // Determine if it's a raw file (PDF) or image
    const resourceType = publicId.includes("/raw/") ? "raw" : "image";

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
    });

    return result.result === "ok";
  } catch (error) {
    console.error("Error deleting document from Cloudinary:", error);
    return false;
  }
};

// Helper function to delete multiple documents
export const deleteMultipleDocumentsFromCloudinary = async (publicIds) => {
  if (!publicIds || publicIds.length === 0) return true;

  try {
    ensureConfigured();
    // Group by resource type
 const images = publicIds.filter((id) => !id.includes("/raw/"));
 const raws = publicIds.filter((id) => id.includes("/raw/"));

 if (images.length > 0) {
   await cloudinary.api.delete_resources(images, { resource_type: "image" });
 }

 if (raws.length > 0) {
   await cloudinary.api.delete_resources(raws, { resource_type: "raw" });
 }

    return true;
  } catch (error) {
    console.error("Error deleting multiple documents:", error);
    return false;
  }
};

// Helper function to get document preview URL (with transformations for images)
export const getDocumentPreviewUrl = (publicId, options = {}) => {
  if (!publicId) return null;
  ensureConfigured();

  // Check if it's a PDF
  if (publicId.includes("/raw/")) {
    return cloudinary.url(publicId, {
      resource_type: "raw",
      ...options,
    });
  }

  // For new PDFs and Images (both resource_type: "image")
  return cloudinary.url(publicId, {
    resource_type: "image",
    transformation: [
      { width: 400, height: 400, crop: "limit" },
      { quality: "auto" },
      { fetch_format: "auto" },
    ],
    ...options,
  });
};;


// Helper function to validate document quality (for images)
export const validateDocumentQuality = async (publicId) => {
  try {
    ensureConfigured();

    // If the ID contains /raw/, we must specify resource_type to fetch it
    const options = publicId.includes("/raw/") ? { resource_type: "raw" } : {};
    const result = await cloudinary.api.resource(publicId, options);

    if (!result || !result.bytes) {
      return { valid: false, reason: "Document is corrupted or unreadable" };
    }

    // Logic for PDFs (now under image type OR raw type)
    if (result.format === "pdf" || result.resource_type === "raw") {
      const sizeLimit = 10 * 1024 * 1024; // 10MB
      if (result.bytes > sizeLimit) {
        return {
          valid: false,
          reason: "PDF file size is too large (Max 10MB).",
        };
      }
      return { valid: true };
    }

    // Logic for actual Images
    if (result.resource_type === "image") {
      if (result.width < 300 || result.height < 300) {
        return { valid: false, reason: "Image resolution is too low." };
      }
      if (result.bytes > 5 * 1024 * 1024) {
        return {
          valid: false,
          reason: "Image file size is too large (Max 5MB).",
        };
      }
    }

    return { valid: true };
  } catch (error) {
    console.error("Error validating document quality:", error);
    return { valid: false, reason: "Could not validate document quality" };
  }
};
