import jwt from "jsonwebtoken";
import { User, Buyer, Seller, Admin } from "../models/index.js";


// Protect routes - user must be authenticated
export const protect = async (req, res, next) => {
  let token;

  // Check for token in Authorization header
  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith('Bearer')
  ) {
    token = req.headers.authorization.split(' ')[1];
  }
  // Check for token in cookies (if using cookies)
  else if (req.cookies && req.cookies.token) {
    token = req.cookies.token;
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Not authorized to access this route'
    });
  }

  try {
    // Verify token
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Get user from database
    const user = await User.findById(decoded.id)
      .select('-password')
      .populate('buyerProfile sellerProfile adminProfile');

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    if (!user.isActive) {
      return res.status(401).json({
        success: false,
        error: 'Account is deactivated'
      });
    }

    // Attach user to request
    req.user = user;
    
    // Get full profile based on role
    if (user.role === 'buyer' && user.buyerProfile) {
      req.profile = user.buyerProfile;
    } else if (user.role === 'seller' && user.sellerProfile) {
      req.profile = user.sellerProfile;
    } else if (user.role === 'admin' && user.adminProfile) {
      req.profile = user.adminProfile;
    }

    next();
  } catch (error) {
    console.error('Auth middleware error:', error);
    return res.status(401).json({
      success: false,
      error: 'Not authorized to access this route'
    });
  }
};

// Role-based authorization middleware
export const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Not authenticated'
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: `User role ${req.user.role} is not authorized to access this route`
      });
    }

    next();
  };
};

// Check if user is verified seller
export const isVerifiedSeller = async (req, res, next) => {
  if (req.user.role !== 'seller') {
    return res.status(403).json({
      success: false,
      error: 'Only sellers can access this route'
    });
  }

  try {
    const seller = await Seller.findById(req.user.sellerProfile._id);
    
    if (!seller || seller.verificationStatus !== 'verified') {
      return res.status(403).json({
        success: false,
        error: 'Seller account is not verified'
      });
    }

    req.seller = seller;
    next();
  } catch (error) {
    console.error('Seller verification check error:', error);
    return res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
};

// Optional authentication (user may or may not be logged in)
export const optionalAuth = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  
  if (!token) {
    return next(); // Continue without user
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password');
    
    if (user && user.isActive) {
      req.user = user;
    }
    
    next();
  } catch (error) {
    // Invalid token, continue without user
    next();
  }
};