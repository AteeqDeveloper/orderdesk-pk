import dns from "node:dns";

dns.setServers(["8.8.8.8", "1.1.1.1"]);

import "../config/loadEnv.js";
import mongoose from "mongoose";
import User from "../models/user.js";
import { hashPassword } from "../utils/password.js";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

class ResetError extends Error {}

const isValidEmail = (email) =>
  typeof email === "string" &&
  email.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function resetExistingSuperAdminPassword({
  email: targetEmail = process.env.SUPER_ADMIN_RESET_EMAIL,
  password = process.env.SUPER_ADMIN_RESET_PASSWORD,
  confirmation = process.env.SUPER_ADMIN_RESET_CONFIRM,
} = {}) {
  if (confirmation !== "RESET_SUPER_ADMIN_PASSWORD") {
    throw new ResetError(
      "Set the explicit reset confirmation environment variable before continuing."
    );
  }

  const email =
    typeof targetEmail === "string" ? targetEmail.trim().toLowerCase() : "";
  if (!isValidEmail(email)) {
    throw new ResetError(
      "Set SUPER_ADMIN_RESET_EMAIL to a valid existing Super Admin email."
    );
  }
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 1024
  ) {
    throw new ResetError(
      "Set SUPER_ADMIN_RESET_PASSWORD to a temporary password of 8 to 1024 characters."
    );
  }

  const mongoUri = process.env.MONGO_URI?.trim();
  if (!mongoUri) {
    throw new ResetError("MONGO_URI must be configured for this operator action.");
  }

  let connected = false;
  let failure;
  try {
    await mongoose.connect(mongoUri);
    connected = true;

    const user = await User.findOne({ email }).select("_id role status");
    if (!user) {
      throw new ResetError("No existing account matches SUPER_ADMIN_RESET_EMAIL.");
    }
    if (user.role !== "super_admin") {
      throw new ResetError("The target account is not a Super Admin.");
    }
    if (user.status === "suspended") {
      throw new ResetError(
        "The target account is suspended. Reactivate it before resetting its password."
      );
    }

    const passwordHash = await hashPassword(password);
    const update = await User.updateOne(
      {
        _id: user._id,
        role: "super_admin",
        status: { $ne: "suspended" },
      },
      {
        $set: { password: passwordHash },
        $inc: { authVersion: 1 },
      },
      { runValidators: true }
    );
    if (update.modifiedCount !== 1) {
      throw new ResetError(
        "The target account changed during setup; no password reset was confirmed."
      );
    }
  } catch (error) {
    failure =
      error instanceof ResetError
        ? error
        : new ResetError(
            "Database operation failed. Check backend configuration; sensitive error details were omitted."
          );
  } finally {
    if (connected || mongoose.connection.readyState !== 0) {
      try {
        await mongoose.disconnect();
      } catch {
        if (!failure) {
          failure = new ResetError(
            "Database disconnect failed; the password update may already have completed."
          );
        }
      }
    }
  }

  if (failure) throw failure;
  return { passwordReset: true };
}

const run = async () => {
  try {
    await resetExistingSuperAdminPassword();
    console.log(
      "The existing Super Admin password was reset. Sign in again and remove temporary environment variables."
    );
  } catch (error) {
    console.error(
      `Super Admin password reset failed: ${
        error instanceof ResetError
          ? error.message
          : "Unexpected failure; sensitive details were omitted."
      }`
    );
    process.exitCode = 1;
  }
};

const invokedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (invokedPath === import.meta.url) {
  await run();
}
