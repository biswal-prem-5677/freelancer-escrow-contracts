<p align="center"><img src="https://raw.githubusercontent.com/biswal-prem-5677/freelancer-escrow-contracts/main/assets/banner.svg" alt="FreelancerEscrow Contracts" width="100%"/></p>

<div align="center">

# ⛓️ FreelancerEscrow: Smart Contracts

**Solidity escrow contracts for trustless freelance payments, with milestones, deadlines and dispute resolution.**

![Solidity](https://img.shields.io/badge/Solidity-363636?style=for-the-badge&logo=solidity&logoColor=white)
![Hardhat](https://img.shields.io/badge/Hardhat-FFF100?style=for-the-badge&logo=ethereum&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Tests](https://img.shields.io/badge/Tests-76%20passing-2ea44f?style=for-the-badge)
![Network](https://img.shields.io/badge/Network-Polygon%20Amoy-8247E5?style=for-the-badge&logo=polygon&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)

</div>

---

## Overview

This repository holds the on-chain half of **FreelancerEscrow**, a decentralized platform where clients lock funds in a contract and freelancers are paid when work is delivered. The web application that uses these contracts lives in **[freelancer-escrow-dapp](https://github.com/biswal-prem-5677/freelancer-escrow-dapp)**.

## Features

- **Simple and multi-milestone escrows:** up to 10 phases per escrow.
- **Deadline enforcement:** automatic refund when a deadline passes.
- **Cancellation:** escrows can be cancelled before work is submitted.
- **Dispute resolution:** owner arbitration for contested work.
- **Configurable platform fee:** from 0% to 5%.
- **Gas-safe transfers:** uses `call{value:}("")` for ERC-4337 smart-wallet compatibility.

## Quick start

```bash
git clone https://github.com/biswal-prem-5677/freelancer-escrow-contracts.git
cd freelancer-escrow-contracts
npm install

npx hardhat compile
npx hardhat test          # 76 tests
```

## Deploy

Create a `.env` file with your deployer key and RPC settings (see `hardhat.config.ts` for the variable names), then:

```bash
npx hardhat run scripts/deploy.ts --network amoy
```

## Project structure

```text
freelancer-escrow-contracts/
├── contracts/FreelancerEscrow.sol   # Main escrow contract
├── scripts/deploy.ts                # Deployment script
├── test/FreelancerEscrow.test.ts    # 76 tests
├── hardhat.config.ts
└── package.json
```

## Security note

This project targets a testnet. Have the contracts independently reviewed and audited before using them with real funds on mainnet.

## Author

Built by **[Priyabrata Biswal](https://github.com/biswal-prem-5677)**.
