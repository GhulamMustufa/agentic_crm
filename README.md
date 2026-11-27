# Agentic Business OS

> An AI-assisted accounting and back-office platform that reads your bank statements, matches payments to invoices, and keeps your financial books balanced automatically.

[![CI](https://github.com/GhulamMustufa/agentic_crm/actions/workflows/ci.yml/badge.svg)](https://github.com/GhulamMustufa/agentic_crm/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/badge/Node.js-20.x-green.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-blue.svg)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-Proprietary-red.svg)](<>)

---

## What Is Agentic Business OS?

Managing business finances usually means spending hours uploading bank statements, typing in bills, matching customer payments, and fixing small mistakes. **Agentic Business OS** does that busywork for you in the background while keeping strict math rules in charge.

### How It Keeps Your Money Safe

1. **The AI Suggests, the Math Decides:** AI reads your statements and suggests categories or invoice matches, but it can **never** directly change your ledger or balances. Every entry is checked by strict, predictable math code first (Debits must always equal Credits).
2. **Human Review When Unsure:** If the AI is less than **95% sure**, or if something looks unusual (a blurry photo, a duplicate, a balance mismatch, or a locked month), it pauses and puts the item in your **Review & Approvals** inbox so you can confirm it in one click.
3. **Company Data Stays Separate:** Each business workspace is strictly isolated so one company can never see another company's users, invoices, or bank records.
4. **Full History & Audit Trail:** Every upload, AI suggestion, approval, and change is permanently logged so nothing is ever silently altered.

---

## System Flow & Architecture

### High-Level Architecture

```mermaid
flowchart LR
    User["Business Owner / Bookkeeper"] --> Web["Web App (Next.js)"]
    Web -->|"REST API (Port 4000)"| API["Backend Server (NestJS)"]

    subgraph Core["Backend Modules"]
        Auth["Login, Team Invites & Permissions"]
        Bank["Bank Statement Reader (PDF, CSV, Images)"]
        AI["AI Accountant (Advisory Suggestions)"]
        Math["Strict Math & Ledger Engine"]
        Inv["Invoices, Bills & Email Sending"]
        Ops["Payroll & Inventory"]
        Review["Review & Approvals Inbox"]
    end

    API --> Core
    Bank --> AI
    AI -->|"Confidence >= 95%"| Math
    AI -->|"Needs Human Check"| Review
    Review -->|"User Approves / Splits"| Math

    Math --> DB[("PostgreSQL Database")]
    Bank --> Files["File Storage (Local or S3)"]
    Inv --> Email["Email Service (Resend)"]
    AI --> LLM["AI Providers (Gemini, OpenAI, Claude, DeepSeek)"]
```

### How a Bank Statement Moves Through the System

```mermaid
flowchart TD
    Upload["1. Upload Statement (PDF, CSV, PNG, JPG, or WebP)"] --> Security["2. File & Duplicate Check"]
    Security --> Extract["3. Read Rows & Dates (Bank Adapters or Vision AI)"]
    Extract --> BalanceCheck{"4. Does Math Add Up? Opening + Credits - Debits == Closing"}

    BalanceCheck -->|No| FlagFile["Send File Issue to Review & Approvals"]
    BalanceCheck -->|Yes| PeriodCheck{"5. Is Accounting Month Open?"}

    PeriodCheck -->|Locked| FlagPeriod["Hold Backdated Rows in Review & Approvals"]
    PeriodCheck -->|Open| Match["6. Clean Payee Names & Match Invoices / Categories"]

    Match --> Confidence{"7. AI Confidence >= 95%?"}
    Confidence -->|Yes| Post["8. Post Balanced Entry & Mark Invoices Paid"]
    Confidence -->|No| Human["8. Send to Review & Approvals Inbox"]

    Human -->|"Approve / Split / Personal Draw"| Post
    Post --> Reports["9. Live Trial Balance, Profit & Loss, and Balance Sheet"]
```

---

## Key Features

### 1. Statement Uploads (PDF, CSV & Screenshots)

- **Multiple File Types:** Upload digital PDFs, CSV exports, or photos/screenshots (`.png`, `.jpg`, `.jpeg`, `.webp` up to 15 MB).
- **Specialized Bank Readers:** Built-in support for Malaysian banks (**Maybank**, **Maybank Islamic**, **CIMB**, **Public Bank**, **RHB**, **Hong Leong**, **AmBank**, **Bank Islam**) plus a universal reader and Vision AI fallback for other banks worldwide.
- **Smart Date & Math Checks:** Automatically handles regional date formats (like `DD/MM/YYYY` vs `MM/DD/YYYY` by bank), rejects non-statement images or unreadable photos, and checks that opening balance, deposits, withdrawals, and closing balance match down to the exact cent.
- **Duplicate Protection:** Prevents the same file or overlapping transactions from being recorded twice.

### 2. Smart Matching & Auto-Bookkeeping

- **Pre-Loaded Vendor Knowledge:** Recognizes 100+ common SaaS, cloud, travel, and payment providers (AWS, Google, Stripe, Slack, Uber, etc.) from Day 1.
- **Typo-Tolerant Name Matching:** Matches messy bank memos or slight customer name typos (e.g., `Staright` vs `Starlight`) to the right open invoice.
- **Payment Gateway Fee Handling:** When Stripe or PayPal deducts a fee before paying out, the system automatically records the fee (Account `6030`) and marks the full invoice as paid.
- **Multi-Invoice Batch Matching:** Matches a single lump-sum bank deposit to the exact combination of open invoices it pays.

### 3. Review & Approvals (Exception Center)

- **Clear Inbox:** Only items needing attention appear here, grouped by vendor with plain-English explanations.
- **Quick Actions:**
  - **Approve & Record:** Accept the AI suggestion and post it to the books.
  - **Split Transaction:** Divide one mixed receipt (like office supplies + team meals) across multiple categories with live balance validation.
  - **Personal Draw:** Mark an accidental personal card swipe as an owner draw (Account `3020`) so it stays out of company expenses.
  - **Ignore / Decide Later:** Skip duplicates or hold an item for later review.

### 4. Invoices, Bills, Payroll & Inventory

- **Invoices & Bills:** Create customer invoices and vendor bills, email invoices directly to clients, track partial payments, and safely reverse mistakes without deleting history.
- **Locked Accounting Months:** Close and lock past months from **Settings** so no one can accidentally edit or backdate transactions into finalized tax periods.
- **Payroll & Inventory:** Calculate employee pay and tax deductions with fixed formulas, and track product stock levels and cost of goods sold.

### 5. Live Financial Reports & Workspace Tools

- **Always Up-to-Date Reports:** View your **Profit & Loss**, **Balance Sheet**, and **Trial Balance** anytime, with click-through details down to the source transaction.
- **Team & Security:** Invite teammates by email, manage roles (`OWNER`, `ADMIN`, `CONTROLLER`, `BOOKKEEPER`, `AUDITOR`), and recover passwords securely.
- **Public Home & Calculators:** Includes a public landing page (`/`), ROI calculator, and feature comparison alongside the app dashboard (`/overview`).

---

## Project Structure

```text
├── .github/workflows/       # Automated checks that run on every code push
├── docs/                    # Plain-English guides and engineering standards
│   ├── adr/                 # Key architecture decisions
│   ├── SYSTEM_ONBOARDING_GUIDE.md
│   ├── ACCOUNTING_CONCEPTS_AND_EXCEPTIONS.md
│   ├── ARCHITECTURE.md
│   └── PRODUCT.md
├── frontend/                # Web app (Next.js 16 + React 19 + Tailwind CSS)
│   ├── e2e/                 # Automated browser tests (Playwright)
│   └── src/app/             # Public landing page, auth pages, and dashboard pages
├── prisma/                  # Database schema, migrations, and seed script
├── src/
│   ├── core/                # Shared tools (AI gateway, config, email, storage, security)
│   ├── migrations/          # SQL database migration files
│   └── modules/             # Business features (banking, invoices, ledger, payroll, inventory, audit, etc.)
└── test/
    ├── integration/         # End-to-end backend API tests
    └── unit/                # Unit tests for math, parsers, and services
```

---

## Getting Started

### Prerequisites

- **Node.js** 20 or higher
- **npm** 10 or higher
- **PostgreSQL** 16 or higher (or Neon Postgres)
- **Redis** 7 or higher _(optional for local development; falls back to in-memory queues)_

### Setup

```bash
# 1. Clone the repository
git clone https://github.com/GhulamMustufa/agentic_crm.git
cd agentic_crm

# 2. Install backend and frontend packages
npm ci
npm --prefix frontend ci

# 3. Set up your environment file
cp .env.example .env

# 4. Sync the database schema
npx prisma generate
npx prisma db push
```

### Run Locally

```bash
# Run both backend (http://localhost:4000) and frontend (http://localhost:3000)
npm run dev
```

Or run them separately:

```bash
# Backend API (Port 4000, health check at /health)
npm run start:dev

# Frontend Web App (Port 3000)
npm --prefix frontend run dev
```

### Run Checks & Tests

```bash
# Backend unit & integration tests (49 test files, 314 tests)
npm test

# TypeScript checks
npm run typecheck
npm --prefix frontend run typecheck

# Linting & formatting
npm run lint
npm run format:check
npm --prefix frontend run lint

# Browser end-to-end tests (6 Playwright suites)
npm --prefix frontend run test:e2e

# Production builds
npm run build
npm --prefix frontend run build
```

---

## Where to Read More

| What You Want to Learn               | Document                                                                                   |
| :----------------------------------- | :----------------------------------------------------------------------------------------- |
| **Plain-English Walkthrough**        | [`docs/SYSTEM_ONBOARDING_GUIDE.md`](docs/SYSTEM_ONBOARDING_GUIDE.md)                       |
| **Account Codes & Exceptions Guide** | [`docs/ACCOUNTING_CONCEPTS_AND_EXCEPTIONS.md`](docs/ACCOUNTING_CONCEPTS_AND_EXCEPTIONS.md) |
| **Why Agentic OS vs. QuickBooks**    | [`docs/WHY_AGENTIC_OS_VS_QUICKBOOKS.md`](docs/WHY_AGENTIC_OS_VS_QUICKBOOKS.md)             |
| **Product Vision & User Roles**      | [`docs/PRODUCT.md`](docs/PRODUCT.md)                                                       |
| **Detailed System Architecture**     | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)                                             |
| **Database Schema**                  | [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md)                                       |
| **API Rules & Endpoints**            | [`docs/API_STANDARDS.md`](docs/API_STANDARDS.md)                                           |
| **Coding & AI Safety Rules**         | [`AGENTS.md`](AGENTS.md)                                                                   |
