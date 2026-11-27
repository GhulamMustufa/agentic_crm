# Agentic Business OS — Plain English Platform Guide

> **Welcome to the Agentic Business OS!**  
> This guide is written for anyone—whether you are a non-technical stakeholder, a founder, or a junior engineer—to understand **what this platform does**, **how to use it**, **how the code is organized**, and **why each technology was chosen**.

---

## 1. The Big Picture: What is This Platform?

Think of **Agentic Business OS** as an **"Autonomous AI Accountant & Financial Operating System"** for businesses.

### The Problem It Solves

Running a company requires hundreds of hours of tedious financial paperwork:

- Uploading bank statements and matching line items.
- Writing customer invoices and tracking overdue payments.
- Categorizing expenses (Is this office equipment, cloud hosting, or travel?).
- Running payroll and deducting employee taxes.
- Generating Profit & Loss (P&L) and Balance Sheet reports.

Traditionally, a human bookkeeper spends hours doing this manually every week.

### The Solution: Autonomous AI with "Guardrails"

This platform uses **AI agents** (like specialized digital accountants) to do 95% of that manual work automatically:

1. It reads bank statements and matches them to invoices.
2. It categorizes purchases into the right accounting categories.
3. It balances the company ledger automatically.

### The Golden Rule: "Deterministic Guardrails"

Large Language Models (AI) can hallucinate or make arithmetic errors. Because you cannot afford mistakes with money, the platform enforces a strict golden rule:

> **The AI is only an Advisor. Deterministic Code is the Boss.**

- The AI **proposes** ("I think this $1,420 charge is Cloudflare hosting").
- The math code **validates** (Does Debits == Credits? Does the organization exist? Is the money positive?).
- If the AI is unsure (confidence < 95%), it stops and sends an alert to the **Review & Approvals** center for a human to click **"Approve & Record"**, **"Split"**, **"Personal Draw"**, or **"Ignore / Unmatched"**.

---

## 2. Walkthrough: The User Journey & Screen Flows

Here is how a real user interacts with the platform step-by-step:

```
[1. Home (/) & Auth (/login, /register, /invite, /forgot-password)]
         │
         ▼
[2. Executive Dashboard (/overview)] ───► See today's books status & AI activity
         │
         ├───► [3. Banking Feed (/banking)] ──────► Upload PDF, CSV, or Photo/Screenshot
         │                                              │ AI/Adapter extracts transactions
         │                                              ▼
         ├───► [4. Review & Approvals (/exceptions)] ◄─ Confirm, Split, or mark Personal Draw
         │
         ├───► [5. Invoices & Bills (/invoices)] ──► Manage & email invoices and vendor bills
         │
         ├───► [6. Transactions (/transactions)] ──► View verified balanced records
         │
         ├───► [7. Reports (/reports)] ────────────► Live P&L, Balance Sheet & Trial Balance
         │
         └───► [8. Settings (/settings)] ──────────► Team invites & Fiscal Period Locking
```

### Screen 1: Public Home (`/`), Registration, Login & Invitations

- **What it does:** Visitors see the public landing page (`/`) with a QuickBooks comparison and ROI calculator. Business owners can sign up (`/register`), log in (`/login`), reset forgotten passwords (`/forgot-password`, `/reset-password`), or accept a team invite (`/invite`).
- **Why it matters:** Keeps each company's workspace strictly isolated. Company A can _never_ see Company B's financial data.

### Screen 2: Executive Dashboard (`/overview`)

- **What it does:** The morning overview for the CEO or CFO.
- **What you see:**
  - **Books Status:** A green checkmark stating "Up to date".
  - **Transactions Processed:** How many transactions the AI categorized autonomously (e.g. 97% auto-categorized).
  - **Reconciled Amount:** Total dollar amount matched this month.
  - **Action Cards:** Quick shortcuts to upload statements or review exceptions.

### Screen 3: Banking & Statement Upload (`/banking`)

- **What it does:** This is where raw financial documents enter the system.
- **The Flow:**
  1. The user drags and drops a bank statement (**PDF**, **CSV**, or **Image/Screenshot** in PNG, JPEG, or WebP up to 15 MB).
  2. Specialized bank readers (Maybank, CIMB, Public Bank, RHB, Hong Leong, AmBank, Bank Islam) or Vision AI extract rows and interpret bank-specific date formats.
  3. The system verifies statement balance math (`Opening + Deposits - Withdrawals == Closing`), cleans vendor names (e.g., `AMZN*MKTP US` -> _Amazon_), matches open invoices (including gateway fee deductions, fuzzy typos, and multi-invoice lump-sum payments), and posts high-confidence matches (`>= 95%`) automatically.

### Screen 4: Review & Approvals (`/exceptions`)

- **What it does:** The review desk for transactions needing quick confirmation. Whenever the AI is less than 95% certain, detects a balance mismatch, or sees dates inside a locked month, it pauses and brings the item here instead of guessing with your money.
- **The 6 Types of Exceptions:**
  1. **Unrecognized Payee:** New vendor or unclear wire memo.
  2. **Invoice Mismatch:** Amount paid differs from the open invoice total.
  3. **Duplicate Entry:** The same statement or charge was detected twice.
  4. **Missing Receipt:** Card swipe missing tax receipt proof.
  5. **File or Image Issue:** Blurry, corrupted, password-protected, or non-statement file/photo.
  6. **Locked Period Attempt:** Backdated transactions falling inside a closed accounting month.
- **The User Actions:** Review the AI suggestion (grouped by payee) and click **"Approve & Record"**, **"Split"** (divide across multiple categories), **"Personal Draw"** (tag personal card spend to Owner Draw `3020`), **"Ignore / Unmatched"**, or **"Decide Later"**.
- **Deep-Dive Documentation:** See [`ACCOUNTING_CONCEPTS_AND_EXCEPTIONS.md`](./ACCOUNTING_CONCEPTS_AND_EXCEPTIONS.md) for the complete guide.

### Screen 5: Invoices & Bills (`/invoices`)

- **What it does:** Tracks money coming in from clients (Accounts Receivable / Money In) and bills owed to suppliers (Accounts Payable / Money Out), with 1-click email dispatching to customers.
- **What you see:**
  - List of customer invoices and vendor bills.
  - Status badges: `Paid`, `Awaiting Payment`, `Overdue`, `Draft`.
  - Real-time calculation of outstanding receivables and upcoming vendor obligations.

### Screen 6: Transactions & Records (`/transactions`)

- **What it does:** The verified accounting book of record.
- **What you see:**
  - Every single financial movement with its debit, credit, standard account code (`1010 Cash`, `1200 AR`, `4010 Revenue`, `5010 Hosting`), and balanced status.
  - Guarantees 100% balance: Total Debits always equals Total Credits down to the exact cent.

### Screen 7: Real-Time Financial Reports (`/reports`)

- **What it does:** Generates authoritative financial statements on the fly:
  1. **Profit & Loss (P&L):** Revenue minus Expenses = Net Income.
  2. **Balance Sheet:** Assets = Liabilities + Owner Equity.
  3. **Trial Balance:** Account-by-account invariant proof.
  4. **AI Financial Commentary:** Plain-English summary explaining cash runway and burn rate.

### Screen 8: Settings & Period Locking (`/settings`)

- **What it does:** Manage team member invitations, organization currency/fiscal year settings, and lock closed accounting months (`OPEN`, `CLOSED`, `LOCKED`) so historical records cannot be accidentally altered.

---

## 3. Technology Stack & Why Each Tool Was Chosen

We chose modern, battle-tested tools to ensure enterprise reliability and ease of maintenance:

| Tool / Technology         | What it is                     | Why we use it (Plain English Reason)                                                                                                            |
| :------------------------ | :----------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Node.js (v20+)**        | JavaScript Runtime             | Runs both the frontend and backend on all operating systems without extra software.                                                             |
| **TypeScript**            | Type-safe programming language | Catches errors _before_ the code ever runs. Prevents typos, missing properties, and calculation mistakes.                                       |
| **NestJS**                | Enterprise Backend Framework   | Organizes server code into clean, modular blocks (Controllers, Services, Repositories) so complex financial code never becomes messy spaghetti. |
| **Next.js 16 (React 19)** | Modern Frontend Framework      | Builds fast, responsive web pages with instant page navigation and server-side rendering.                                                       |
| **TailwindCSS**           | Styling Framework              | Allows rapid, beautiful UI styling with consistent colors, dark mode support, and clean spacing.                                                |
| **Prisma ORM**            | Database Toolkit               | Acts as the translator between TypeScript and SQL. Makes database queries safe, readable, and type-checked.                                     |
| **Neon PostgreSQL**       | Cloud SQL Database             | The gold-standard relational database for financial records. Guarantees ACID compliance (transactions never partially fail).                    |
| **Vitest & Supertest**    | Backend Test Runners           | Runs 314 automated tests across 49 test files in seconds to verify math calculations, parsers, and security gates.                              |
| **Playwright**            | Browser Automation Tester      | Opens a real browser, clicks buttons, and verifies 6 end-to-end user flows work for real users.                                                 |
| **Husky & Lint-Staged**   | Git Pre-commit Police          | Prevents broken code, ugly formatting, or bad commit messages from ever being pushed to GitHub.                                                 |

---

## 4. File Structure & Where Everything Lives

Here is how the project files are laid out:

```
agentic_crm/
├── docs/                        # Architectural documentation, design system, coding rules
├── prisma/
│   └── schema.prisma            # The database blueprint (Users, Invoices, Ledger, Exceptions)
│
├── src/                         # BACKEND CODE (NestJS Server - Port 4000)
│   ├── main.ts                  # Backend entry point (starts server, CORS, error handling)
│   ├── app.module.ts            # Root module wiring all sub-modules together
│   ├── core/                    # Core infrastructure
│   │   ├── config/              # Environment variables schema validation (Zod)
│   │   ├── errors/              # Standard system error handling & HTTP filters
│   │   ├── logging/             # Structured JSON logger
│   │   ├── prisma/              # Database connection service
│   │   └── queue/               # In-memory background task queue
│   │
│   └── modules/                 # BUSINESS MODULES
│       ├── identity/            # User registration, login, JWT security tokens
│       ├── organization/        # Multi-tenant companies, members, settings
│       ├── ledger/              # Core accounting: Chart of Accounts, Journal Entries, Reports
│       ├── counterparties/      # Customers and Vendors directory
│       ├── invoices/            # Customer invoicing, vendor bills, payment recording
│       ├── banking/             # Bank accounts, statement uploads, transaction matching
│       ├── payroll/             # Employees, salary compensations, deterministic payroll runs
│       ├── inventory/           # Products, stock batches, FIFO valuation, recount adjustments
│       ├── exceptions/          # AI Exception Resolution Center (human approvals)
│       ├── agents/              # AI Agents (Accountant Agent, Payroll Agent, Inventory Agent)
│       └── audit/               # Immutable audit trail recording every user and AI action
│
├── frontend/                    # FRONTEND CODE (Next.js Web App - Port 3000)
│   ├── package.json             # Frontend dependencies and scripts
│   ├── src/
│   │   ├── app/                 # Next.js App Router (The Pages)
│   │   │   ├── page.tsx         # Public landing page, ROI calculator & comparison (/)
│   │   │   ├── (auth)/          # Login, Register, Setup, Invite, Forgot/Reset Password
│   │   │   └── (dashboard)/     # Main app layout with sidebar navigation
│   │   │       ├── overview/    # Executive dashboard (/overview)
│   │   │       ├── banking/     # Bank statement upload page (/banking)
│   │   │       ├── exceptions/  # AI Exception Center page (/exceptions)
│   │   │       ├── invoices/    # Invoices & Bills page (/invoices)
│   │   │       ├── transactions/# General ledger transactions page (/transactions)
│   │   │       ├── reports/     # Financial statements P&L & Balance Sheet (/reports)
│   │   │       └── settings/    # Team invites & Period Locking (/settings)
│   │   │
│   │   ├── components/ui/       # Reusable UI widgets (Button, Card, Table, Badge, Input)
│   │   └── lib/                 # Frontend helpers (API client, currency formatting)
│   └── e2e/                     # Playwright automated browser test suites
│
└── package.json                 # Root project scripts (npm run dev, npm test, etc.)
```

---

## 5. How Data Flows Through the System

Here is an example of what happens when a user performs an action:

```
[User Browser]
      │  Types email/password and logs in
      ▼
[Frontend Next.js]
      │  Sends HTTP POST to http://localhost:4000/api/v1/auth/login
      ▼
[NestJS Backend Controller]
      │  Validates request schema (Zod / class-validator)
      ▼
[Identity Service]
      │  Hashes password with bcrypt, checks database via Prisma
      ▼
[PostgreSQL Database]
      │  Returns user record
      ▼
[NestJS Backend]
      │  Generates JWT Access Token & Refresh Token, records an Audit Log entry
      ▼
[User Browser]
      │  Stores session token and redirects to Dashboard (/overview)
```

---

## 6. How a Fresh Developer Can Get Started in 5 Minutes

If a new engineer joins the project today, here are the only steps they need to follow:

```bash
# 1. Clone the repository and install dependencies
git clone https://github.com/GhulamMustufa/agentic_crm.git
cd agentic_crm
npm install
cd frontend && npm install && cd ..

# 2. Synchronize database schema (connects to live Neon cloud DB in .env)
npx prisma db push

# 3. Start both backend and frontend together with ONE command
npm run dev

# 4. Open browser
# Frontend: http://localhost:3000
# Backend API: http://localhost:4000/api/v1
```

To run all automated quality tests:

```bash
npm run typecheck       # Checks for TypeScript errors
npm test                # Runs all 314 backend unit & integration tests (49 files)
npm run frontend:test   # Runs 6 Playwright automated browser E2E test suites
```

---

## 7. What is Done vs. What Can Be Built in the Future

### Currently Completed

- [x] **Multi-Tenant Foundation & Auth:** Company onboarding, JWT auth, team invitations, password recovery, and role-based permissions.
- [x] **Double-Entry General Ledger:** Immutable accounts, debits/credits balance checks, and fiscal period locking.
- [x] **Customer Invoicing & Vendor Bills:** AR/AP flows, email dispatching, and FIFO inventory depletion.
- [x] **Multi-Format Banking Pipeline:** PDF, CSV, and Vision AI image/screenshot ingestion, bank-aware date parsing, and balance checksum validation.
- [x] **Smart Reconciliation & Exception Center:** Fuzzy matching, gateway fee splitting (`6030`), multi-invoice batch matching, split transactions, and personal draw tagging (`3020`).
- [x] **Deterministic Payroll:** Gross-to-net salary withholding formulas and ledger posting.
- [x] **Real-Time Financial Reporting:** P&L, Balance Sheet, Trial Balance.
- [x] **Full Frontend UI & Marketing Home:** Public landing page (`/`), dashboard (`/overview`), banking upload, invoices, transactions, reports, and settings.
- [x] **Automated Testing Suite:** 49 backend test files (314 tests) and 6 Playwright browser test suites.
- [x] **CI/CD Pipeline:** GitHub Actions workflow with parallel test validation.

### Future Roadmap (Ideas for Next Phases)

1. **Live Bank Feed Integrations:** Connect to Plaid or open-banking APIs to pull bank transactions automatically without uploading files.
2. **Notification Bots:** Send Slack or WhatsApp alerts to the founder whenever an invoice is paid or an exception needs review.
3. **Multi-Currency Support:** Support international transactions with automatic FX rate conversions and foreign exchange gain/loss ledger accounts.
4. **PDF Invoice Generator:** Generate downloadable PDF invoices with custom company logos for customers.
