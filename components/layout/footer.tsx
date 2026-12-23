import Link from "next/link";
import Image from "next/image";
import { BrandMark } from "@/components/ui/brand-mark";
import { StellarLedgerBadge } from "@/components/layout/stellar-ledger-badge";
import { SITE } from "@/lib/data/site";
import testnetManifest from "@/.deployments/testnet.json";
import mainnetManifest from "@/.deployments/mainnet.json";
import whatsappIcon from "@/public/icons/whatsapp.svg";
import telegramIcon from "@/public/icons/telegram.svg";

export function Footer() {
  const activeManifest = SITE.isMainnet ? mainnetManifest : testnetManifest;
  const contractId = activeManifest.contractId?.trim() || null;
  const explorerContractUrl = contractId
    ? `https://stellar.expert/explorer/${SITE.isMainnet ? "public" : "testnet"}/contract/${contractId}`
    : null;

  return (
    <footer className="bg-ink-900 py-16 text-surface-50">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-12 px-6 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-6">
          <BrandMark />
          <p className="max-w-md text-base md:text-lg leading-relaxed text-surface-50/60">
            Money, by message. Built for the way people already talk.
          </p>
          <p className="text-base text-surface-50/50">
            Tella is a service operated by {SITE.legalName}.
          </p>

          <div className="flex flex-col gap-3 pt-2 text-base text-surface-50/70">
            <a
              href={SITE.whatsappLink}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2.5 transition-colors hover:text-surface-50"
            >
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent-500">
                <Image src={whatsappIcon} alt="" width={13} height={13} />
              </span>
              WhatsApp
            </a>
            {SITE.telegramLink && (
              <a
                href={SITE.telegramLink}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2.5 transition-colors hover:text-surface-50"
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-50/10">
                  <Image src={telegramIcon} alt="" width={13} height={13} />
                </span>
                Telegram
              </a>
            )}
          </div>
        </div>

        <nav aria-label="Footer">
          <ul className="grid grid-cols-2 gap-x-12 gap-y-4 text-base sm:grid-cols-3">
            <li>
              <Link
                href={SITE.termsUrl}
                className="text-surface-50/60 transition-colors hover:text-surface-50"
              >
                Terms
              </Link>
            </li>
            <li>
              <Link
                href={SITE.privacyUrl}
                className="text-surface-50/60 transition-colors hover:text-surface-50"
              >
                Privacy
              </Link>
            </li>
            <li>
              <Link
                href={SITE.dataDeletionUrl}
                className="text-surface-50/60 transition-colors hover:text-surface-50"
              >
                Data Deletion
              </Link>
            </li>
            {/* Rendered only when there's a real profile to point at. This
                used to link to "https://x.com/" — the bare site, labelled
                Twitter — which reads worse than having no link at all. */}
            {SITE.twitterUrl && (
              <li>
                <a
                  href={SITE.twitterUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-surface-50/60 transition-colors hover:text-surface-50"
                >
                  Twitter
                </a>
              </li>
            )}
          </ul>
        </nav>
      </div>

      <div className="mt-12 border-t border-surface-50/10">
        <div className="mx-auto flex max-w-[1400px] flex-col gap-3 px-6 pt-8 text-sm text-surface-50/40 sm:flex-row sm:items-center sm:justify-between">
          <span>
            © {new Date().getFullYear()} {SITE.legalName}. All rights reserved.
          </span>
          <div className="flex flex-wrap items-center gap-4 font-mono text-xs">
            <StellarLedgerBadge
              networkLabel={SITE.isMainnet ? "Stellar Mainnet" : "Stellar Testnet MVP"}
            />
            {explorerContractUrl && contractId && (
              <a
                href={explorerContractUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-surface-50/70 underline decoration-surface-50/30 underline-offset-4 transition-colors hover:text-surface-50"
              >
                tella-policy: {contractId.slice(0, 6)}…{contractId.slice(-4)}
              </a>
            )}
            <a
              href={SITE.repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-surface-50/60 transition-colors hover:text-surface-50"
            >
              GitHub
            </a>
          </div>
        </div>
      </div>
    </footer>
  );
}
