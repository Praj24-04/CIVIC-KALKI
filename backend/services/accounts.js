/**
 * CIVIC-KALKI — account rules shared by sign-up, the admin's "Add user" and
 * "Change Role / Area", so the three can never disagree.
 */

const crypto = require('crypto');
const { VALID_ROLES } = require('../constants/roles');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const NAME_MAX_LENGTH = 100;
// No look-alike characters (0/O, 1/l/I), so a password read aloud or copied by hand works.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const TEMP_PASSWORD_LENGTH = 14;

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/** Name and email of a new account, trimmed; the email lower-cased. Throws 400. */
function newAccountIdentity({ name, email }) {
  if (!name || typeof name !== 'string' || name.trim() === '') {
    throw httpError('"name" is required and must be a non-empty string.');
  }
  if (name.trim().length > NAME_MAX_LENGTH) {
    throw httpError(`"name" must be at most ${NAME_MAX_LENGTH} characters.`);
  }
  if (!email || typeof email !== 'string' || email.trim() === '') {
    throw httpError('"email" is required and must be a non-empty string.');
  }
  if (!EMAIL_RE.test(email.trim())) {
    throw httpError('Invalid email format.');
  }
  return { name: name.trim(), email: email.trim().toLowerCase() };
}

/** Throws 400 unless the password is long enough. */
function checkPassword(password) {
  if (!password || typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw httpError(`"password" is required and must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
}

/**
 * A role and the area that goes with it:
 *   coordinator_area    → the ward given (required)
 *   coordinator_general → 'Unassigned' (the records with no ward)
 *   anyone else         → no area
 * Throws 400 for an unknown role or a missing ward.
 */
function roleAndArea(role, assignedArea) {
  if (!role || typeof role !== 'string' || !VALID_ROLES.includes(role)) {
    throw httpError(`Role is required and must be one of: ${VALID_ROLES.join(', ')}.`);
  }
  if (role === 'coordinator_area') {
    if (!assignedArea || typeof assignedArea !== 'string' || assignedArea.trim() === '') {
      throw httpError('assignedArea is required for coordinator_area role.');
    }
    return { role, assignedArea: assignedArea.trim() };
  }
  if (role === 'coordinator_general') return { role, assignedArea: 'Unassigned' };
  return { role, assignedArea: null };
}

/** A strong random password for an account the admin creates (shown once). */
function temporaryPassword(length = TEMP_PASSWORD_LENGTH) {
  let out = '';
  for (let i = 0; i < length; i += 1) out += PASSWORD_ALPHABET[crypto.randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

module.exports = { newAccountIdentity, checkPassword, roleAndArea, temporaryPassword, MIN_PASSWORD_LENGTH };
