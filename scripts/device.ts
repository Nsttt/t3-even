import { Device } from "../src/bridge/device.ts";

const device = new Device();
if (process.argv[2] === "pair") {
  if (!process.stdout.isTTY) throw new Error("Run in a private terminal.");
  console.log("Enter this one-time code in Even Hub within ten minutes:", device.enroll());
} else if (process.argv[2] === "revoke") {
  device.revoke();
  console.log("Phone access revoked. Rebuild Private packages to renew the notification URL.");
} else {
  throw new Error("Expected pair or revoke.");
}
