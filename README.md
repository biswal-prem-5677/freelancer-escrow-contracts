# FreelancerEscrow — Smart Contract

Solidity smart contract for the FreelancerEscrow decentralized escrow platform.

## Features
- Simple & multi-milestone escrows (up to 10 phases)
- Deadline enforcement with auto-refund
- Escrow cancellation (pre-submission)
- Dispute resolution (owner arbitration)
- Configurable platform fee (0-5%)
- Gas-safe transfers (`call{value:}("")` for ERC-4337 compatibility)

## Setup

```bash
npm install
npx hardhat compile
npx hardhat test      # 76 tests
```

## Deploy

```bash
# Set environment variables in .env
npx hardhat run scripts/deploy.ts --network amoy
```

## Tests: 76 passing
