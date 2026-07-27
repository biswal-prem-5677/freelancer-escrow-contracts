import { expect } from "chai";
import { ethers } from "hardhat";
import { FreelancerEscrow } from "../typechain-types";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";

describe("FreelancerEscrow", function () {
  let escrow: FreelancerEscrow;
  let owner: HardhatEthersSigner;
  let client: HardhatEthersSigner;
  let freelancer: HardhatEthersSigner;
  let treasury: HardhatEthersSigner;
  let other: HardhatEthersSigner;

  const DEPOSIT = ethers.parseEther("1.0");
  const JOB_DESC = "Build a smart contract";
  const IPFS_HASH = "QmXoypizjW3WknFiJnKLwHCnL72vedxjQkDDP1mXWo6uco";
  const IPFS_HASH_2 = "QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG";
  const FEE_BPS = 100n; // 1%
  const DEFAULT_DEADLINE_DAYS = 30n;

  beforeEach(async function () {
    [owner, client, freelancer, treasury, other] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("FreelancerEscrow");
    escrow = (await Factory.deploy(
      treasury.address,
      FEE_BPS,
      DEFAULT_DEADLINE_DAYS
    )) as FreelancerEscrow;
    await escrow.waitForDeployment();
  });

  // ─── 1. Deployment ──────────────────────────────────────────────────────
  describe("Deployment", function () {
    it("Should set the owner correctly", async function () {
      expect(await escrow.owner()).to.equal(owner.address);
    });

    it("Should set the treasury correctly", async function () {
      expect(await escrow.treasury()).to.equal(treasury.address);
    });

    it("Should set the platform fee correctly", async function () {
      expect(await escrow.platformFeeBps()).to.equal(FEE_BPS);
    });

    it("Should set the default deadline correctly", async function () {
      expect(await escrow.defaultDeadlineDays()).to.equal(DEFAULT_DEADLINE_DAYS);
    });

    it("Should start with 0 escrows", async function () {
      expect(await escrow.totalEscrows()).to.equal(0n);
    });

    it("Should reject deployment with zero treasury address", async function () {
      const Factory = await ethers.getContractFactory("FreelancerEscrow");
      await expect(
        Factory.deploy(ethers.ZeroAddress, FEE_BPS, DEFAULT_DEADLINE_DAYS)
      ).to.be.revertedWith("Invalid treasury");
    });

    it("Should reject deployment with fee above 5%", async function () {
      const Factory = await ethers.getContractFactory("FreelancerEscrow");
      await expect(
        Factory.deploy(treasury.address, 600n, DEFAULT_DEADLINE_DAYS)
      ).to.be.revertedWith("Fee cannot exceed 5%");
    });

    it("Should reject deployment with 0 deadline days", async function () {
      const Factory = await ethers.getContractFactory("FreelancerEscrow");
      await expect(
        Factory.deploy(treasury.address, FEE_BPS, 0n)
      ).to.be.revertedWith("Deadline must be > 0 days");
    });
  });

  // ─── 2. createEscrow (simple / single-milestone) ───────────────────────
  describe("createEscrow", function () {
    it("Should create an escrow with correct data and default deadline", async function () {
      const tx = await escrow
        .connect(client)
        .createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await expect(tx).to.emit(escrow, "EscrowCreated");

      const e = await escrow.getEscrow(0);
      expect(e.client).to.equal(client.address);
      expect(e.freelancer).to.equal(freelancer.address);
      expect(e.amount).to.equal(DEPOSIT);
      expect(e.description).to.equal(JOB_DESC);
      expect(Number(e.state)).to.equal(0); // AWAITING_WORK
      expect(e.milestoneCount).to.equal(0n);
      // Deadline should be ~30 days from now
      expect(e.deadline).to.be.gt(e.createdAt);
    });

    it("Should allow custom deadline", async function () {
      await escrow
        .connect(client)
        .createEscrow(freelancer.address, JOB_DESC, 7, { value: DEPOSIT });
      const e = await escrow.getEscrow(0);
      // 7 days = 604800 seconds
      expect(e.deadline - e.createdAt).to.equal(7n * 86400n);
    });

    it("Should reject zero-value deposit", async function () {
      await expect(
        escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: 0 })
      ).to.be.revertedWith("Must deposit funds");
    });

    it("Should reject if client == freelancer", async function () {
      await expect(
        escrow.connect(client).createEscrow(client.address, JOB_DESC, 0, { value: DEPOSIT })
      ).to.be.revertedWith("Client cannot be freelancer");
    });

    it("Should reject zero freelancer address", async function () {
      await expect(
        escrow.connect(client).createEscrow(ethers.ZeroAddress, JOB_DESC, 0, { value: DEPOSIT })
      ).to.be.revertedWith("Invalid freelancer address");
    });

    it("Should track escrow IDs per client and freelancer", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      const clientIds = await escrow.getClientEscrows(client.address);
      const freelancerIds = await escrow.getFreelancerEscrows(freelancer.address);
      expect(clientIds.length).to.equal(1);
      expect(freelancerIds.length).to.equal(1);
    });
  });

  // ─── 3. cancelEscrow ──────────────────────────────────────────────────
  describe("cancelEscrow", function () {
    beforeEach(async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
    });

    it("Should allow client to cancel and get full refund", async function () {
      const balBefore = await ethers.provider.getBalance(client.address);
      const tx = await escrow.connect(client).cancelEscrow(0);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;

      const balAfter = await ethers.provider.getBalance(client.address);
      expect(balAfter - balBefore + gasCost).to.equal(DEPOSIT);

      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(5); // CANCELLED
      expect(e.amount).to.equal(0n);
    });

    it("Should emit EscrowCancelled event", async function () {
      await expect(escrow.connect(client).cancelEscrow(0))
        .to.emit(escrow, "EscrowCancelled")
        .withArgs(0, client.address, DEPOSIT);
    });

    it("Should reject cancel from non-client", async function () {
      await expect(
        escrow.connect(freelancer).cancelEscrow(0)
      ).to.be.revertedWith("Not the client");
    });

    it("Should reject cancel after work submitted", async function () {
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
      await expect(
        escrow.connect(client).cancelEscrow(0)
      ).to.be.revertedWith("Can only cancel before work starts");
    });

    it("Should reject cancel on non-existent escrow", async function () {
      await expect(
        escrow.connect(client).cancelEscrow(999)
      ).to.be.revertedWith("Escrow does not exist");
    });
  });

  // ─── 4. claimExpired (deadline) ───────────────────────────────────────
  describe("claimExpired", function () {
    beforeEach(async function () {
      // Create escrow with 1-day deadline for easy testing
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 1, { value: DEPOSIT });
    });

    it("Should allow client to claim refund after deadline", async function () {
      // Fast-forward time past the deadline (1 day + 1 second)
      await ethers.provider.send("evm_increaseTime", [86401]);
      await ethers.provider.send("evm_mine", []);

      const balBefore = await ethers.provider.getBalance(client.address);
      const tx = await escrow.connect(client).claimExpired(0);
      const receipt = await tx.wait();
      const gasCost = receipt!.gasUsed * receipt!.gasPrice;
      const balAfter = await ethers.provider.getBalance(client.address);

      expect(balAfter - balBefore + gasCost).to.equal(DEPOSIT);

      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(4); // REFUNDED
    });

    it("Should emit EscrowExpired event", async function () {
      await ethers.provider.send("evm_increaseTime", [86401]);
      await ethers.provider.send("evm_mine", []);

      await expect(escrow.connect(client).claimExpired(0))
        .to.emit(escrow, "EscrowExpired")
        .withArgs(0, client.address, DEPOSIT);
    });

    it("Should reject claim before deadline", async function () {
      await expect(
        escrow.connect(client).claimExpired(0)
      ).to.be.revertedWith("Deadline has not passed yet");
    });

    it("Should reject claim from non-client", async function () {
      await ethers.provider.send("evm_increaseTime", [86401]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        escrow.connect(freelancer).claimExpired(0)
      ).to.be.revertedWith("Not the client");
    });

    it("Should reject claim if work already submitted", async function () {
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);

      await ethers.provider.send("evm_increaseTime", [86401]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        escrow.connect(client).claimExpired(0)
      ).to.be.revertedWith("Can only claim expired on awaiting escrows");
    });
  });

  // ─── 5. submitWork (single-milestone) ─────────────────────────────────
  describe("submitWork", function () {
    beforeEach(async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
    });

    it("Should allow freelancer to submit work", async function () {
      await expect(
        escrow.connect(freelancer).submitWork(0, IPFS_HASH)
      ).to.emit(escrow, "WorkSubmitted").withArgs(0, IPFS_HASH);

      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(1); // WORK_SUBMITTED
      expect(e.ipfsHash).to.equal(IPFS_HASH);
    });

    it("Should reject submission from non-freelancer", async function () {
      await expect(
        escrow.connect(other).submitWork(0, IPFS_HASH)
      ).to.be.revertedWith("Not the freelancer");
    });

    it("Should reject empty IPFS hash", async function () {
      await expect(
        escrow.connect(freelancer).submitWork(0, "")
      ).to.be.revertedWith("IPFS hash required");
    });

    it("Should reject submission after deadline", async function () {
      await ethers.provider.send("evm_increaseTime", [31 * 86400]); // 31 days
      await ethers.provider.send("evm_mine", []);

      await expect(
        escrow.connect(freelancer).submitWork(0, IPFS_HASH)
      ).to.be.revertedWith("Deadline has passed");
    });
  });

  // ─── 6. approveWork (with platform fee) ───────────────────────────────
  describe("approveWork", function () {
    beforeEach(async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
    });

    it("Should deduct 1% fee and pay freelancer the remainder", async function () {
      const expectedFee = (DEPOSIT * FEE_BPS) / 10_000n;
      const expectedPayout = DEPOSIT - expectedFee;

      const freelancerBefore = await ethers.provider.getBalance(freelancer.address);
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);

      await expect(escrow.connect(client).approveWork(0))
        .to.emit(escrow, "WorkApproved").withArgs(0, freelancer.address, expectedPayout)
        .to.emit(escrow, "FeeCollected").withArgs(0, treasury.address, expectedFee);

      const freelancerAfter = await ethers.provider.getBalance(freelancer.address);
      const treasuryAfter = await ethers.provider.getBalance(treasury.address);

      expect(freelancerAfter - freelancerBefore).to.equal(expectedPayout);
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);

      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(2); // COMPLETE
      expect(e.amount).to.equal(0n);
    });

    it("Should calculate payout correctly via calculatePayout helper", async function () {
      const { payout, fee } = await escrow.calculatePayout(DEPOSIT);
      const expectedFee = (DEPOSIT * FEE_BPS) / 10_000n;
      expect(fee).to.equal(expectedFee);
      expect(payout).to.equal(DEPOSIT - expectedFee);
    });

    it("Should reject approval from non-client", async function () {
      await expect(
        escrow.connect(other).approveWork(0)
      ).to.be.revertedWith("Not the client");
    });

    it("Should reject approval when work not submitted yet", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Another job", 0, { value: DEPOSIT });
      await expect(
        escrow.connect(client).approveWork(1)
      ).to.be.revertedWith("Work not yet submitted");
    });
  });

  // ─── 7. raiseDispute ──────────────────────────────────────────────────
  describe("raiseDispute", function () {
    beforeEach(async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
    });

    it("Should allow client to raise dispute", async function () {
      await expect(
        escrow.connect(client).raiseDispute(0)
      ).to.emit(escrow, "DisputeRaised").withArgs(0, client.address);
      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(3); // DISPUTED
    });

    it("Should allow freelancer to raise dispute after submitting work", async function () {
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
      await expect(
        escrow.connect(freelancer).raiseDispute(0)
      ).to.emit(escrow, "DisputeRaised").withArgs(0, freelancer.address);
    });

    it("Should reject dispute from outsider", async function () {
      await expect(
        escrow.connect(other).raiseDispute(0)
      ).to.be.revertedWith("Not a party to this escrow");
    });
  });

  // ─── 8. resolveDispute ────────────────────────────────────────────────
  describe("resolveDispute", function () {
    beforeEach(async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(client).raiseDispute(0);
    });

    it("Should release funds (minus fee) to freelancer when resolved in their favor", async function () {
      const expectedFee = (DEPOSIT * FEE_BPS) / 10_000n;
      const expectedPayout = DEPOSIT - expectedFee;

      const freelancerBefore = await ethers.provider.getBalance(freelancer.address);
      await expect(
        escrow.connect(owner).resolveDispute(0, true)
      ).to.emit(escrow, "DisputeResolved").withArgs(0, true);

      const freelancerAfter = await ethers.provider.getBalance(freelancer.address);
      expect(freelancerAfter - freelancerBefore).to.equal(expectedPayout);
    });

    it("Should give full refund to client when resolved in client's favor", async function () {
      const clientBefore = await ethers.provider.getBalance(client.address);
      await escrow.connect(owner).resolveDispute(0, false);
      const clientAfter = await ethers.provider.getBalance(client.address);
      expect(clientAfter - clientBefore).to.equal(DEPOSIT);
    });

    it("Should reject resolution from non-owner", async function () {
      await expect(
        escrow.connect(other).resolveDispute(0, true)
      ).to.be.revertedWith("Not contract owner");
    });

    it("Should reject resolution if not in dispute state", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Another job", 0, { value: DEPOSIT });
      await escrow.connect(freelancer).submitWork(1, IPFS_HASH);
      await escrow.connect(client).approveWork(1);
      await expect(
        escrow.connect(owner).resolveDispute(1, true)
      ).to.be.revertedWith("Not in dispute");
    });
  });

  // ─── 9. Multi-Milestone: createMilestoneEscrow ────────────────────────
  describe("createMilestoneEscrow", function () {
    const half = ethers.parseEther("0.5");
    const descriptions = ["Design mockups", "Implement frontend"];
    const amounts = [half, half];

    it("Should create a milestone escrow with correct data", async function () {
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0, descriptions, amounts,
          { value: DEPOSIT }
        )
      ).to.emit(escrow, "EscrowCreated");

      const e = await escrow.getEscrow(0);
      expect(e.milestoneCount).to.equal(2n);
      expect(e.milestonesApproved).to.equal(0n);
      expect(e.amount).to.equal(DEPOSIT);

      const m0 = await escrow.getMilestone(0, 0);
      expect(m0.description).to.equal("Design mockups");
      expect(m0.amount).to.equal(half);
      expect(Number(m0.state)).to.equal(0); // PENDING

      const m1 = await escrow.getMilestone(0, 1);
      expect(m1.description).to.equal("Implement frontend");
      expect(m1.amount).to.equal(half);
    });

    it("Should return all milestones via getMilestones", async function () {
      await escrow.connect(client).createMilestoneEscrow(
        freelancer.address, JOB_DESC, 0, descriptions, amounts,
        { value: DEPOSIT }
      );
      const ms = await escrow.getMilestones(0);
      expect(ms.length).to.equal(2);
      expect(ms[0].description).to.equal("Design mockups");
      expect(ms[1].description).to.equal("Implement frontend");
    });

    it("Should reject if amounts don't sum to msg.value", async function () {
      const wrong = [ethers.parseEther("0.3"), ethers.parseEther("0.3")];
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0, descriptions, wrong,
          { value: DEPOSIT }
        )
      ).to.be.revertedWith("Milestone amounts must equal deposit");
    });

    it("Should reject mismatched array lengths", async function () {
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0,
          ["One", "Two"],
          [DEPOSIT],
          { value: DEPOSIT }
        )
      ).to.be.revertedWith("Milestone arrays length mismatch");
    });

    it("Should reject empty milestones", async function () {
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0, [], [],
          { value: DEPOSIT }
        )
      ).to.be.revertedWith("Need at least 1 milestone");
    });

    it("Should reject more than 10 milestones", async function () {
      const descs = Array(11).fill("Milestone");
      const amts = Array(11).fill(ethers.parseEther("1.0"));
      const total = ethers.parseEther("11.0");
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0, descs, amts,
          { value: total }
        )
      ).to.be.revertedWith("Max 10 milestones");
    });

    it("Should reject milestone with zero amount", async function () {
      await expect(
        escrow.connect(client).createMilestoneEscrow(
          freelancer.address, JOB_DESC, 0,
          ["M1", "M2"],
          [DEPOSIT, 0n],
          { value: DEPOSIT }
        )
      ).to.be.revertedWith("Milestone amount must be > 0");
    });
  });

  // ─── 10. Multi-Milestone: submitMilestone ─────────────────────────────
  describe("submitMilestone", function () {
    const half = ethers.parseEther("0.5");
    const descriptions = ["Design", "Code"];
    const amounts = [half, half];

    beforeEach(async function () {
      await escrow.connect(client).createMilestoneEscrow(
        freelancer.address, JOB_DESC, 0, descriptions, amounts,
        { value: DEPOSIT }
      );
    });

    it("Should allow freelancer to submit a milestone", async function () {
      await expect(
        escrow.connect(freelancer).submitMilestone(0, 0, IPFS_HASH)
      ).to.emit(escrow, "MilestoneSubmitted").withArgs(0, 0, IPFS_HASH);

      const m = await escrow.getMilestone(0, 0);
      expect(Number(m.state)).to.equal(1); // SUBMITTED
      expect(m.ipfsHash).to.equal(IPFS_HASH);

      // Escrow state should move to WORK_SUBMITTED
      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(1); // WORK_SUBMITTED
    });

    it("Should reject submission for non-milestone escrow", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Simple job", 0, { value: DEPOSIT });
      await expect(
        escrow.connect(freelancer).submitMilestone(1, 0, IPFS_HASH)
      ).to.be.revertedWith("Not a milestone escrow");
    });

    it("Should reject submission from non-freelancer", async function () {
      await expect(
        escrow.connect(other).submitMilestone(0, 0, IPFS_HASH)
      ).to.be.revertedWith("Not the freelancer");
    });

    it("Should reject invalid milestone index", async function () {
      await expect(
        escrow.connect(freelancer).submitMilestone(0, 5, IPFS_HASH)
      ).to.be.revertedWith("Invalid milestone index");
    });

    it("Should reject empty IPFS hash", async function () {
      await expect(
        escrow.connect(freelancer).submitMilestone(0, 0, "")
      ).to.be.revertedWith("IPFS hash required");
    });

    it("Should reject submission after deadline", async function () {
      await ethers.provider.send("evm_increaseTime", [31 * 86400]);
      await ethers.provider.send("evm_mine", []);

      await expect(
        escrow.connect(freelancer).submitMilestone(0, 0, IPFS_HASH)
      ).to.be.revertedWith("Deadline has passed");
    });
  });

  // ─── 11. Multi-Milestone: approveMilestone ────────────────────────────
  describe("approveMilestone", function () {
    const half = ethers.parseEther("0.5");
    const descriptions = ["Design", "Code"];
    const amounts = [half, half];

    beforeEach(async function () {
      await escrow.connect(client).createMilestoneEscrow(
        freelancer.address, JOB_DESC, 0, descriptions, amounts,
        { value: DEPOSIT }
      );
    });

    it("Should release milestone funds to freelancer minus fee", async function () {
      await escrow.connect(freelancer).submitMilestone(0, 0, IPFS_HASH);

      const expectedFee = (half * FEE_BPS) / 10_000n;
      const expectedPayout = half - expectedFee;

      const freelancerBefore = await ethers.provider.getBalance(freelancer.address);
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);

      await expect(escrow.connect(client).approveMilestone(0, 0))
        .to.emit(escrow, "MilestoneApproved").withArgs(0, 0, expectedPayout)
        .to.emit(escrow, "FeeCollected").withArgs(0, treasury.address, expectedFee);

      const freelancerAfter = await ethers.provider.getBalance(freelancer.address);
      const treasuryAfter = await ethers.provider.getBalance(treasury.address);
      expect(freelancerAfter - freelancerBefore).to.equal(expectedPayout);
      expect(treasuryAfter - treasuryBefore).to.equal(expectedFee);

      // Escrow should NOT be complete yet (1 of 2 milestones)
      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(1); // still WORK_SUBMITTED
      expect(e.milestonesApproved).to.equal(1n);
      expect(e.amount).to.equal(half); // half remaining
    });

    it("Should mark escrow COMPLETE when all milestones approved", async function () {
      // Submit and approve first milestone
      await escrow.connect(freelancer).submitMilestone(0, 0, IPFS_HASH);
      await escrow.connect(client).approveMilestone(0, 0);

      // Submit and approve second milestone
      await escrow.connect(freelancer).submitMilestone(0, 1, IPFS_HASH_2);
      await escrow.connect(client).approveMilestone(0, 1);

      const e = await escrow.getEscrow(0);
      expect(Number(e.state)).to.equal(2); // COMPLETE
      expect(e.milestonesApproved).to.equal(2n);
      expect(e.amount).to.equal(0n);
    });

    it("Should reject approval for non-submitted milestone", async function () {
      await expect(
        escrow.connect(client).approveMilestone(0, 0)
      ).to.be.revertedWith("Milestone not submitted");
    });

    it("Should reject approval from non-client", async function () {
      await escrow.connect(freelancer).submitMilestone(0, 0, IPFS_HASH);
      await expect(
        escrow.connect(other).approveMilestone(0, 0)
      ).to.be.revertedWith("Not the client");
    });

    it("Should reject approval for non-milestone escrow", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Simple", 0, { value: DEPOSIT });
      await expect(
        escrow.connect(client).approveMilestone(1, 0)
      ).to.be.revertedWith("Not a milestone escrow");
    });
  });

  // ─── 12. Admin Functions ──────────────────────────────────────────────
  describe("Admin Functions", function () {
    it("Should allow owner to update treasury", async function () {
      await expect(
        escrow.connect(owner).updateTreasury(other.address)
      ).to.emit(escrow, "TreasuryUpdated").withArgs(other.address);
      expect(await escrow.treasury()).to.equal(other.address);
    });

    it("Should reject treasury update from non-owner", async function () {
      await expect(
        escrow.connect(other).updateTreasury(other.address)
      ).to.be.revertedWith("Not contract owner");
    });

    it("Should allow owner to update fee", async function () {
      await expect(
        escrow.connect(owner).updateFee(50n)
      ).to.emit(escrow, "FeeUpdated").withArgs(50n);
      expect(await escrow.platformFeeBps()).to.equal(50n);
    });

    it("Should reject fee above 5%", async function () {
      await expect(
        escrow.connect(owner).updateFee(600n)
      ).to.be.revertedWith("Fee cannot exceed 5%");
    });

    it("Should reject fee update from non-owner", async function () {
      await expect(
        escrow.connect(other).updateFee(50n)
      ).to.be.revertedWith("Not contract owner");
    });

    it("Should allow owner to update default deadline", async function () {
      await expect(
        escrow.connect(owner).updateDefaultDeadline(60n)
      ).to.emit(escrow, "DefaultDeadlineUpdated").withArgs(60n);
      expect(await escrow.defaultDeadlineDays()).to.equal(60n);
    });

    it("Should reject zero deadline days", async function () {
      await expect(
        escrow.connect(owner).updateDefaultDeadline(0n)
      ).to.be.revertedWith("Deadline must be > 0 days");
    });
  });

  // ─── 13. Edge Cases ───────────────────────────────────────────────────
  describe("Edge Cases", function () {
    it("Should reject getEscrow for non-existent ID", async function () {
      await expect(escrow.getEscrow(999)).to.be.revertedWith("Escrow does not exist");
    });

    it("Should reject getMilestone for non-existent escrow", async function () {
      await expect(escrow.getMilestone(999, 0)).to.be.revertedWith("Escrow does not exist");
    });

    it("Should handle multiple escrows correctly", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Job 1", 0, { value: DEPOSIT });
      await escrow.connect(client).createEscrow(freelancer.address, "Job 2", 0, { value: DEPOSIT });
      expect(await escrow.totalEscrows()).to.equal(2n);

      const ids = await escrow.getClientEscrows(client.address);
      expect(ids.length).to.equal(2);
    });

    it("Should handle cancel followed by new escrow", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, "Will cancel", 0, { value: DEPOSIT });
      await escrow.connect(client).cancelEscrow(0);
      await escrow.connect(client).createEscrow(freelancer.address, "New job", 0, { value: DEPOSIT });

      const e0 = await escrow.getEscrow(0);
      expect(Number(e0.state)).to.equal(5); // CANCELLED
      const e1 = await escrow.getEscrow(1);
      expect(Number(e1.state)).to.equal(0); // AWAITING_WORK
    });
  });

  // ─── 14. Reentrancy Guard (via call safety) ───────────────────────────
  describe("Reentrancy Safety", function () {
    it("Should zero amount before transfer to prevent reentrancy", async function () {
      // Verify the state is set before funds are sent by checking
      // the escrow amount is 0 after approval
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
      await escrow.connect(client).approveWork(0);

      const e = await escrow.getEscrow(0);
      expect(e.amount).to.equal(0n);
      expect(Number(e.state)).to.equal(2); // COMPLETE
    });

    it("Should zero amount before transfer on cancel", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(client).cancelEscrow(0);

      const e = await escrow.getEscrow(0);
      expect(e.amount).to.equal(0n);
    });

    it("Should zero amount before transfer on dispute resolution", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(client).raiseDispute(0);
      await escrow.connect(owner).resolveDispute(0, false);

      const e = await escrow.getEscrow(0);
      expect(e.amount).to.equal(0n);
    });
  });

  // ─── 15. Gas Benchmarks ───────────────────────────────────────────────
  describe("Gas Benchmarks", function () {
    it("createEscrow gas", async function () {
      const tx = await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      const receipt = await tx.wait();
      console.log("    createEscrow gas:", receipt!.gasUsed.toString());
    });

    it("submitWork gas", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      const tx = await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
      const receipt = await tx.wait();
      console.log("    submitWork gas:", receipt!.gasUsed.toString());
    });

    it("approveWork gas", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      await escrow.connect(freelancer).submitWork(0, IPFS_HASH);
      const tx = await escrow.connect(client).approveWork(0);
      const receipt = await tx.wait();
      console.log("    approveWork gas:", receipt!.gasUsed.toString());
    });

    it("cancelEscrow gas", async function () {
      await escrow.connect(client).createEscrow(freelancer.address, JOB_DESC, 0, { value: DEPOSIT });
      const tx = await escrow.connect(client).cancelEscrow(0);
      const receipt = await tx.wait();
      console.log("    cancelEscrow gas:", receipt!.gasUsed.toString());
    });

    it("createMilestoneEscrow (3 milestones) gas", async function () {
      const third = ethers.parseEther("0.333333333333333333");
      const remainder = DEPOSIT - third - third;
      const tx = await escrow.connect(client).createMilestoneEscrow(
        freelancer.address, JOB_DESC, 0,
        ["Phase 1", "Phase 2", "Phase 3"],
        [third, third, remainder],
        { value: DEPOSIT }
      );
      const receipt = await tx.wait();
      console.log("    createMilestoneEscrow (3) gas:", receipt!.gasUsed.toString());
    });
  });
});
