// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title FreelancerEscrow
/// @notice Decentralized escrow for client-freelancer work agreements with
///         milestone-based payments, deadline enforcement, and dispute resolution.
/// @dev Collects a configurable platform fee (basis points) on successful completion.
///      Uses call{value:}("") instead of transfer() for ERC-4337 / smart-wallet safety.
contract FreelancerEscrow {

    // ─── Enums ───────────────────────────────────────────────────────────────
    enum EscrowState {
        AWAITING_WORK,      // 0 — funds locked, waiting for freelancer
        WORK_SUBMITTED,     // 1 — freelancer submitted proof (single-milestone mode)
        COMPLETE,           // 2 — all payments released
        DISPUTED,           // 3 — dispute raised, awaiting owner arbitration
        REFUNDED,           // 4 — refunded to client (cancel / dispute loss / expiry)
        CANCELLED           // 5 — client cancelled before work started
    }

    enum MilestoneState {
        PENDING,            // 0 — awaiting submission
        SUBMITTED,          // 1 — freelancer submitted proof
        APPROVED,           // 2 — client approved, funds released
        DISPUTED            // 3 — milestone in dispute
    }

    // ─── Structs ─────────────────────────────────────────────────────────────
    struct Milestone {
        string description;
        uint256 amount;         // MATIC in wei allocated to this milestone
        string ipfsHash;        // proof of work CID
        MilestoneState state;
    }

    struct Escrow {
        uint256 id;
        address payable client;
        address payable freelancer;
        uint256 amount;             // total locked (decreases as milestones are paid)
        string description;
        string ipfsHash;            // legacy single-milestone proof (kept for backward compat)
        EscrowState state;
        uint256 createdAt;
        uint256 deadline;           // unix timestamp — after this, client can claim refund
        uint256 milestoneCount;     // 0 = legacy single-milestone mode
        uint256 milestonesApproved; // counter of approved milestones
    }

    // ─── Storage ─────────────────────────────────────────────────────────────
    address public owner;
    address payable public treasury;
    uint256 public platformFeeBps;          // e.g. 100 = 1%
    uint256 public defaultDeadlineDays;     // default deadline in days (e.g. 30)
    uint256 private _escrowCounter;

    mapping(uint256 => Escrow) public escrows;
    mapping(uint256 => mapping(uint256 => Milestone)) public milestones;
    mapping(address => uint256[]) private clientEscrows;
    mapping(address => uint256[]) private freelancerEscrows;

    // ─── Events ──────────────────────────────────────────────────────────────
    event EscrowCreated(
        uint256 indexed id,
        address indexed client,
        address indexed freelancer,
        uint256 amount,
        uint256 deadline,
        uint256 milestoneCount
    );
    event EscrowCancelled(uint256 indexed id, address client, uint256 refundAmount);
    event EscrowExpired(uint256 indexed id, address client, uint256 refundAmount);
    event WorkSubmitted(uint256 indexed id, string ipfsHash);
    event WorkApproved(uint256 indexed id, address freelancer, uint256 payout);
    event FeeCollected(uint256 indexed id, address treasury, uint256 feeAmount);
    event DisputeRaised(uint256 indexed id, address raisedBy);
    event DisputeResolved(uint256 indexed id, bool releasedToFreelancer);
    event MilestoneSubmitted(uint256 indexed escrowId, uint256 indexed milestoneIndex, string ipfsHash);
    event MilestoneApproved(uint256 indexed escrowId, uint256 indexed milestoneIndex, uint256 payout);
    event TreasuryUpdated(address newTreasury);
    event FeeUpdated(uint256 newFeeBps);
    event DefaultDeadlineUpdated(uint256 newDays);

    // ─── Modifiers ───────────────────────────────────────────────────────────
    modifier onlyOwner() {
        require(msg.sender == owner, "Not contract owner");
        _;
    }

    modifier onlyClient(uint256 id) {
        require(msg.sender == escrows[id].client, "Not the client");
        _;
    }

    modifier onlyFreelancer(uint256 id) {
        require(msg.sender == escrows[id].freelancer, "Not the freelancer");
        _;
    }

    modifier escrowExists(uint256 id) {
        require(id < _escrowCounter, "Escrow does not exist");
        _;
    }

    // ─── Constructor ─────────────────────────────────────────────────────────
    /// @param _treasury           Wallet address that receives platform fees
    /// @param _feeBps             Initial fee in basis points (100 = 1%)
    /// @param _defaultDeadlineDays Default deadline in days for new escrows (e.g. 30)
    constructor(
        address payable _treasury,
        uint256 _feeBps,
        uint256 _defaultDeadlineDays
    ) {
        require(_treasury != address(0), "Invalid treasury");
        require(_feeBps <= 500, "Fee cannot exceed 5%");
        require(_defaultDeadlineDays > 0, "Deadline must be > 0 days");
        owner = msg.sender;
        treasury = _treasury;
        platformFeeBps = _feeBps;
        defaultDeadlineDays = _defaultDeadlineDays;
    }

    // ─── Admin Functions ─────────────────────────────────────────────────────

    /// @notice Update the treasury wallet
    function updateTreasury(address payable _treasury) external onlyOwner {
        require(_treasury != address(0), "Invalid treasury");
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    /// @notice Update the platform fee
    /// @param _feeBps New fee in basis points (max 500 = 5%)
    function updateFee(uint256 _feeBps) external onlyOwner {
        require(_feeBps <= 500, "Fee cannot exceed 5%");
        platformFeeBps = _feeBps;
        emit FeeUpdated(_feeBps);
    }

    /// @notice Update the default deadline for new escrows
    function updateDefaultDeadline(uint256 _days) external onlyOwner {
        require(_days > 0, "Deadline must be > 0 days");
        defaultDeadlineDays = _days;
        emit DefaultDeadlineUpdated(_days);
    }

    // ─── Core: Create ────────────────────────────────────────────────────────

    /// @notice Client creates a simple (single-milestone) escrow
    /// @param freelancerAddr Address of the freelancer
    /// @param description    Job description
    /// @param _deadlineDays  Custom deadline in days (0 = use default)
    function createEscrow(
        address payable freelancerAddr,
        string calldata description,
        uint256 _deadlineDays
    ) external payable returns (uint256) {
        require(msg.value > 0, "Must deposit funds");
        require(freelancerAddr != address(0), "Invalid freelancer address");
        require(freelancerAddr != msg.sender, "Client cannot be freelancer");

        uint256 days_ = _deadlineDays > 0 ? _deadlineDays : defaultDeadlineDays;
        uint256 dl = block.timestamp + (days_ * 1 days);

        uint256 id = _escrowCounter++;

        escrows[id] = Escrow({
            id: id,
            client: payable(msg.sender),
            freelancer: freelancerAddr,
            amount: msg.value,
            description: description,
            ipfsHash: "",
            state: EscrowState.AWAITING_WORK,
            createdAt: block.timestamp,
            deadline: dl,
            milestoneCount: 0,
            milestonesApproved: 0
        });

        clientEscrows[msg.sender].push(id);
        freelancerEscrows[freelancerAddr].push(id);

        emit EscrowCreated(id, msg.sender, freelancerAddr, msg.value, dl, 0);
        return id;
    }

    /// @notice Client creates a multi-milestone escrow
    /// @param freelancerAddr       Address of the freelancer
    /// @param description          Overall job description
    /// @param _deadlineDays        Custom deadline in days (0 = use default)
    /// @param milestoneDescriptions Descriptions for each milestone
    /// @param milestoneAmounts      MATIC (in wei) for each milestone — must sum to msg.value
    function createMilestoneEscrow(
        address payable freelancerAddr,
        string calldata description,
        uint256 _deadlineDays,
        string[] calldata milestoneDescriptions,
        uint256[] calldata milestoneAmounts
    ) external payable returns (uint256) {
        require(msg.value > 0, "Must deposit funds");
        require(freelancerAddr != address(0), "Invalid freelancer address");
        require(freelancerAddr != msg.sender, "Client cannot be freelancer");
        uint256 count = milestoneDescriptions.length;
        require(count > 0, "Need at least 1 milestone");
        require(count == milestoneAmounts.length, "Milestone arrays length mismatch");
        require(count <= 10, "Max 10 milestones");

        // Verify milestone amounts sum to msg.value
        {
            uint256 totalMilestone;
            for (uint256 i = 0; i < count; i++) {
                require(milestoneAmounts[i] > 0, "Milestone amount must be > 0");
                totalMilestone += milestoneAmounts[i];
            }
            require(totalMilestone == msg.value, "Milestone amounts must equal deposit");
        }

        uint256 dl = block.timestamp + ((_deadlineDays > 0 ? _deadlineDays : defaultDeadlineDays) * 1 days);
        uint256 id = _escrowCounter++;

        escrows[id] = Escrow({
            id: id,
            client: payable(msg.sender),
            freelancer: freelancerAddr,
            amount: msg.value,
            description: description,
            ipfsHash: "",
            state: EscrowState.AWAITING_WORK,
            createdAt: block.timestamp,
            deadline: dl,
            milestoneCount: count,
            milestonesApproved: 0
        });

        for (uint256 i = 0; i < count; i++) {
            milestones[id][i] = Milestone({
                description: milestoneDescriptions[i],
                amount: milestoneAmounts[i],
                ipfsHash: "",
                state: MilestoneState.PENDING
            });
        }

        clientEscrows[msg.sender].push(id);
        freelancerEscrows[freelancerAddr].push(id);

        emit EscrowCreated(id, msg.sender, freelancerAddr, msg.value, dl, count);
        return id;
    }

    // ─── Core: Cancel ────────────────────────────────────────────────────────

    /// @notice Client cancels an escrow BEFORE any work has been submitted.
    ///         Full refund, no platform fee charged.
    /// @param id Escrow ID
    function cancelEscrow(uint256 id)
        external
        escrowExists(id)
        onlyClient(id)
    {
        Escrow storage e = escrows[id];
        require(e.state == EscrowState.AWAITING_WORK, "Can only cancel before work starts");

        // For milestone escrows, ensure no milestones have been submitted
        if (e.milestoneCount > 0) {
            for (uint256 i = 0; i < e.milestoneCount; i++) {
                require(
                    milestones[id][i].state == MilestoneState.PENDING,
                    "Cannot cancel: milestone already submitted"
                );
            }
        }

        e.state = EscrowState.CANCELLED;
        uint256 refund = e.amount;
        e.amount = 0;

        _safeTransfer(e.client, refund);
        emit EscrowCancelled(id, e.client, refund);
    }

    // ─── Core: Deadline / Expiry ─────────────────────────────────────────────

    /// @notice Client claims refund after the deadline has passed and the escrow
    ///         is still in AWAITING_WORK state (freelancer never delivered).
    /// @param id Escrow ID
    function claimExpired(uint256 id)
        external
        escrowExists(id)
        onlyClient(id)
    {
        Escrow storage e = escrows[id];
        require(
            e.state == EscrowState.AWAITING_WORK,
            "Can only claim expired on awaiting escrows"
        );
        require(block.timestamp > e.deadline, "Deadline has not passed yet");

        e.state = EscrowState.REFUNDED;
        uint256 refund = e.amount;
        e.amount = 0;

        _safeTransfer(e.client, refund);
        emit EscrowExpired(id, e.client, refund);
    }

    // ─── Core: Submit Work (single-milestone legacy) ─────────────────────────

    /// @notice Freelancer submits work proof via IPFS hash (single-milestone mode)
    /// @param id       Escrow ID
    /// @param ipfsHash IPFS CID of the submitted work
    function submitWork(uint256 id, string calldata ipfsHash)
        external
        escrowExists(id)
        onlyFreelancer(id)
    {
        Escrow storage e = escrows[id];
        require(e.milestoneCount == 0, "Use submitMilestone for milestone escrows");
        require(e.state == EscrowState.AWAITING_WORK, "Invalid state");
        require(bytes(ipfsHash).length > 0, "IPFS hash required");
        require(block.timestamp <= e.deadline, "Deadline has passed");

        e.ipfsHash = ipfsHash;
        e.state = EscrowState.WORK_SUBMITTED;

        emit WorkSubmitted(id, ipfsHash);
    }

    // ─── Core: Approve Work (single-milestone legacy) ────────────────────────

    /// @notice Client approves the submitted work and releases funds
    /// @param id Escrow ID
    function approveWork(uint256 id)
        external
        escrowExists(id)
        onlyClient(id)
    {
        Escrow storage e = escrows[id];
        require(e.milestoneCount == 0, "Use approveMilestone for milestone escrows");
        require(e.state == EscrowState.WORK_SUBMITTED, "Work not yet submitted");

        e.state = EscrowState.COMPLETE;
        uint256 total = e.amount;
        e.amount = 0;

        _distributePayment(id, e.freelancer, total);
        emit WorkApproved(id, e.freelancer, _payoutOf(total));
    }

    // ─── Core: Milestone Submit & Approve ────────────────────────────────────

    /// @notice Freelancer submits proof for a specific milestone
    /// @param id             Escrow ID
    /// @param milestoneIndex Index of the milestone (0-based)
    /// @param ipfsHash       IPFS CID of the deliverable
    function submitMilestone(
        uint256 id,
        uint256 milestoneIndex,
        string calldata ipfsHash
    )
        external
        escrowExists(id)
        onlyFreelancer(id)
    {
        Escrow storage e = escrows[id];
        require(e.milestoneCount > 0, "Not a milestone escrow");
        require(
            e.state == EscrowState.AWAITING_WORK || e.state == EscrowState.WORK_SUBMITTED,
            "Invalid escrow state"
        );
        require(milestoneIndex < e.milestoneCount, "Invalid milestone index");
        require(block.timestamp <= e.deadline, "Deadline has passed");

        Milestone storage m = milestones[id][milestoneIndex];
        require(m.state == MilestoneState.PENDING, "Milestone not pending");
        require(bytes(ipfsHash).length > 0, "IPFS hash required");

        m.ipfsHash = ipfsHash;
        m.state = MilestoneState.SUBMITTED;

        // Move escrow to WORK_SUBMITTED if it's still AWAITING_WORK
        if (e.state == EscrowState.AWAITING_WORK) {
            e.state = EscrowState.WORK_SUBMITTED;
        }

        emit MilestoneSubmitted(id, milestoneIndex, ipfsHash);
    }

    /// @notice Client approves a specific milestone, releasing its allocated funds
    /// @param id             Escrow ID
    /// @param milestoneIndex Index of the milestone (0-based)
    function approveMilestone(uint256 id, uint256 milestoneIndex)
        external
        escrowExists(id)
        onlyClient(id)
    {
        Escrow storage e = escrows[id];
        require(e.milestoneCount > 0, "Not a milestone escrow");
        require(
            e.state == EscrowState.WORK_SUBMITTED || e.state == EscrowState.AWAITING_WORK,
            "Invalid escrow state"
        );
        require(milestoneIndex < e.milestoneCount, "Invalid milestone index");

        Milestone storage m = milestones[id][milestoneIndex];
        require(m.state == MilestoneState.SUBMITTED, "Milestone not submitted");

        m.state = MilestoneState.APPROVED;
        e.milestonesApproved++;

        uint256 milestoneAmount = m.amount;
        e.amount -= milestoneAmount;

        _distributePayment(id, e.freelancer, milestoneAmount);

        // If all milestones are approved, mark escrow COMPLETE
        if (e.milestonesApproved == e.milestoneCount) {
            e.state = EscrowState.COMPLETE;
        }

        emit MilestoneApproved(id, milestoneIndex, _payoutOf(milestoneAmount));
    }

    // ─── Core: Disputes ──────────────────────────────────────────────────────

    /// @notice Either client or freelancer can raise a dispute
    /// @param id Escrow ID
    function raiseDispute(uint256 id) external escrowExists(id) {
        Escrow storage e = escrows[id];
        require(
            msg.sender == e.client || msg.sender == e.freelancer,
            "Not a party to this escrow"
        );
        require(
            e.state == EscrowState.AWAITING_WORK ||
            e.state == EscrowState.WORK_SUBMITTED,
            "Cannot dispute in current state"
        );

        e.state = EscrowState.DISPUTED;
        emit DisputeRaised(id, msg.sender);
    }

    /// @notice Owner resolves a dispute by releasing to freelancer or refunding client
    /// @param id           Escrow ID
    /// @param releaseFunds true = pay freelancer (minus fee), false = full refund to client
    function resolveDispute(uint256 id, bool releaseFunds)
        external
        onlyOwner
        escrowExists(id)
    {
        Escrow storage e = escrows[id];
        require(e.state == EscrowState.DISPUTED, "Not in dispute");

        uint256 total = e.amount;
        e.amount = 0;

        if (releaseFunds) {
            e.state = EscrowState.COMPLETE;
            _distributePayment(id, e.freelancer, total);
        } else {
            e.state = EscrowState.REFUNDED;
            _safeTransfer(e.client, total);
        }

        emit DisputeResolved(id, releaseFunds);
    }

    // ─── View Functions ──────────────────────────────────────────────────────

    /// @notice Preview how much the freelancer will receive and the fee amount
    function calculatePayout(uint256 totalAmount)
        external
        view
        returns (uint256 payout, uint256 fee)
    {
        fee = (totalAmount * platformFeeBps) / 10_000;
        payout = totalAmount - fee;
    }

    function getEscrow(uint256 id)
        external
        view
        escrowExists(id)
        returns (Escrow memory)
    {
        return escrows[id];
    }

    function getMilestone(uint256 escrowId, uint256 milestoneIndex)
        external
        view
        escrowExists(escrowId)
        returns (Milestone memory)
    {
        require(milestoneIndex < escrows[escrowId].milestoneCount, "Invalid milestone index");
        return milestones[escrowId][milestoneIndex];
    }

    function getMilestones(uint256 escrowId)
        external
        view
        escrowExists(escrowId)
        returns (Milestone[] memory)
    {
        uint256 count = escrows[escrowId].milestoneCount;
        Milestone[] memory result = new Milestone[](count);
        for (uint256 i = 0; i < count; i++) {
            result[i] = milestones[escrowId][i];
        }
        return result;
    }

    function getClientEscrows(address clientAddr)
        external
        view
        returns (uint256[] memory)
    {
        return clientEscrows[clientAddr];
    }

    function getFreelancerEscrows(address freelancerAddr)
        external
        view
        returns (uint256[] memory)
    {
        return freelancerEscrows[freelancerAddr];
    }

    function totalEscrows() external view returns (uint256) {
        return _escrowCounter;
    }

    // ─── Internal Helpers ────────────────────────────────────────────────────

    /// @dev Safe ETH transfer using call() instead of transfer()
    ///      Forwards all gas — compatible with smart wallets (ERC-4337)
    function _safeTransfer(address payable to, uint256 amount) internal {
        (bool success, ) = to.call{value: amount}("");
        require(success, "Transfer failed");
    }

    /// @dev Calculates and distributes payment: fee to treasury, remainder to freelancer
    function _distributePayment(uint256 escrowId, address payable freelancerAddr, uint256 total) internal {
        uint256 fee = (total * platformFeeBps) / 10_000;
        uint256 payout = total - fee;

        if (fee > 0) {
            _safeTransfer(treasury, fee);
            emit FeeCollected(escrowId, treasury, fee);
        }

        _safeTransfer(freelancerAddr, payout);
    }

    /// @dev Returns the payout portion of an amount (total - fee)
    function _payoutOf(uint256 total) internal view returns (uint256) {
        return total - (total * platformFeeBps) / 10_000;
    }
}
