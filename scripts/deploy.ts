import { ethers } from "hardhat";

async function main() {
  console.log("═══════════════════════════════════════════════════════════");
  console.log("  FreelancerEscrow — Deployment Script (v2: Milestones)");
  console.log("═══════════════════════════════════════════════════════════\n");

  const [deployer] = await ethers.getSigners();
  console.log("Deploying with account:", deployer.address);

  const balance = await ethers.provider.getBalance(deployer.address);
  console.log("Account balance:", ethers.formatEther(balance), "MATIC\n");

  // ─── Configuration ──────────────────────────────────────────────────────
  // Treasury = deployer wallet by default. Change this to a dedicated
  // multi-sig wallet address before going to production.
  const treasury = deployer.address;
  const platformFeeBps = 100;      // 1% fee (100 basis points)
  const defaultDeadlineDays = 30;  // 30-day default deadline

  console.log("Configuration:");
  console.log("  Treasury:         ", treasury);
  console.log("  Platform fee:     ", platformFeeBps / 100, "%");
  console.log("  Default deadline: ", defaultDeadlineDays, "days\n");

  // ─── Deploy ─────────────────────────────────────────────────────────────
  const FreelancerEscrow = await ethers.getContractFactory("FreelancerEscrow");
  const escrow = await FreelancerEscrow.deploy(
    treasury,
    platformFeeBps,
    defaultDeadlineDays
  );

  await escrow.waitForDeployment();

  const address = await escrow.getAddress();

  console.log("═══════════════════════════════════════════════════════════");
  console.log("  ✅ FreelancerEscrow deployed to:", address);
  console.log("═══════════════════════════════════════════════════════════\n");

  console.log("Next steps:");
  console.log("  1. Copy this address into frontend/app/config/contracts.ts → CONTRACT_ADDRESSES");
  console.log("  2. Verify on PolygonScan:");
  console.log(`     npx hardhat verify --network amoy ${address} "${treasury}" ${platformFeeBps} ${defaultDeadlineDays}`);
  console.log("");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("❌ Deployment failed:", error);
    process.exit(1);
  });
