const path = require('node:path');
const readline = require('node:readline');
const { ObjectId } = require('mongodb');

require('dotenv').config({
  path: path.resolve(__dirname, '..', '.env'),
});

const { connectDB, getDB, closeDB } = require('../config/db');
const { initAuth } = require('../config/auth');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include uppercase, lowercase, and at least one number.';
  }
  return null;
}

function promptText(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    if (!stdin.isTTY) {
      return reject(new Error('Interactive TTY terminal is required for masked password input.'));
    }

    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let password = '';

    function cleanup() {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
    }

    function onData(char) {
      if (char === '\r' || char === '\n' || char === '\u0004') {
        cleanup();
        stdout.write('\n');
        return resolve(password);
      }

      if (char === '\u0003') {
        cleanup();
        stdout.write('\n');
        return reject(new Error('Cancelled by user.'));
      }

      if (char === '\u007f' || char === '\b') {
        if (password.length > 0) {
          password = password.slice(0, -1);
          stdout.write('\b \b');
        }
        return;
      }

      password += char;
      stdout.write('*');
    }

    stdin.on('data', onData);
  });
}

async function main() {
  try {
    const name = await promptText('Admin Name: ');
    if (!name) {
      console.error('Error: Admin name is required.');
      process.exitCode = 1;
      return;
    }

    const rawEmail = await promptText('Admin Email: ');
    const email = rawEmail.toLowerCase();
    if (!email || !EMAIL_REGEX.test(email)) {
      console.error('Error: Please enter a valid email address.');
      process.exitCode = 1;
      return;
    }

    const password = await promptHidden('Admin Password: ');
    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      console.error(`Error: ${passwordError}`);
      process.exitCode = 1;
      return;
    }

    await connectDB();
    const db = getDB();
    const usersCol = db.collection('user');

    const existing = await usersCol.findOne(
      { email: new RegExp(`^${escapeRegex(email)}$`, 'i') },
      { projection: { _id: 1, role: 1 } }
    );

    if (existing) {
      console.error('Error: An account with this email already exists. Aborting without modifying existing users.');
      process.exitCode = 1;
      return;
    }

    const auth = await initAuth();
    const signUpResult = await auth.api.signUpEmail({
      body: { name, email, password },
    });

    if (!signUpResult || !signUpResult.user || !signUpResult.user.id) {
      console.error('Error: Failed to create admin account via Better Auth.');
      process.exitCode = 1;
      return;
    }

    const adminObjectId = new ObjectId(signUpResult.user.id);
    await usersCol.updateOne(
      { _id: adminObjectId },
      {
        $set: {
          role: 'admin',
          isActive: true,
          updatedAt: new Date(),
        },
      }
    );

    await db.collection('session').deleteMany({ userId: adminObjectId });

    console.log(`Admin account created successfully for ${email} (role: admin, isActive: true).`);
  } catch (error) {
    console.error(`Bootstrap failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await closeDB().catch(() => {});
  }
}

main();
