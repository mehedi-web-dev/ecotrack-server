const PHONE_ALLOWED_CHARS_REGEX = /^\+?[\d\s()-]+$/;

/**
 * Validates and normalizes a phone number string.
 */
function validatePhoneNumber(value, { required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) {
      return { valid: false, error: 'Phone number is required' };
    }
    return { valid: true, phone: null };
  }

  if (typeof value !== 'string') {
    return { valid: false, error: 'Phone number must be a string' };
  }

  const normalized = value.trim().replace(/\s+/g, ' ');
  if (!normalized) {
    if (required) {
      return { valid: false, error: 'Phone number is required' };
    }
    return { valid: true, phone: null };
  }

  if (normalized.length > 25) {
    return { valid: false, error: 'Phone number must not exceed 25 characters' };
  }

  if (!PHONE_ALLOWED_CHARS_REGEX.test(normalized)) {
    return { valid: false, error: 'Phone number contains invalid characters' };
  }

  const digits = normalized.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return { valid: false, error: 'Phone number must contain between 7 and 15 digits' };
  }

  return { valid: true, phone: normalized };
}

module.exports = {
  validatePhoneNumber,
};
