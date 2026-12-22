"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { motion, AnimatePresence, useScroll, useTransform } from "framer-motion";
import { BrandMark } from "@/components/ui/brand-mark";
import { MagneticCta } from "@/components/ui/magnetic-cta";
import { NAV_LINKS, SITE } from "@/lib/data/site";
import telegramIcon from "@/public/icons/telegram.svg";

export function Navbar() {
  const { scrollY } = useScroll();
  const bgOpacity = useTransform(scrollY, [0, 80], [0, 0.85]);
  const borderOpacity = useTransform(scrollY, [0, 80], [0, 0.08]);

  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Lock body scroll while the mobile sheet is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Escape closes the sheet and hands focus back to the button that opened
  // it, so a keyboard user is not left stranded somewhere in the page.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // Close the sheet if the viewport grows past the mobile breakpoint.
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => {
      if (e.matches) setOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return (
    <motion.header
      className="sticky inset-x-0 top-0 z-50 backdrop-blur-md px-[10px] sm:px[72px]"
      style={{
        backgroundColor: useTransform(
          bgOpacity,
          (v) => `rgba(250, 250, 248, ${v})`,
        ),
        borderBottom: "1px solid",
        borderColor: useTransform(
          borderOpacity,
          (v) => `rgba(10, 10, 10, ${v})`,
        ),
      }}
    >
      <div className="mx-auto flex max-w-[1400px] items-center justify-between px-6 py-5">
        <Link
          href="/"
          aria-label="Tella - home"
          data-cursor="grow"
          className="inline-flex min-h-11 items-center"
        >
          <BrandMark />
        </Link>

        <nav aria-label="Primary" className="hidden md:block">
          <ul className="flex items-center gap-10 font-medium text-base text-ink-700">
            {NAV_LINKS.map((link) => (
              <li key={link.href}>
                <a
                  href={link.href}
                  className="group relative inline-flex min-h-11 items-center transition-colors hover:text-ink-900"
                >
                  {link.label}
                  <span className="absolute -bottom-1 left-0 h-px w-full origin-left scale-x-0 bg-ink-900 transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-x-100" />
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="hidden items-center gap-3 md:flex">
          {SITE.telegramLink && (
            <a
              href={SITE.telegramLink}
              target="_blank"
              rel="noopener"
              aria-label="Chat on Telegram"
              data-cursor="grow"
              className="grid h-11 w-11 place-items-center rounded-full bg-ink-900 transition-transform duration-300 hover:-translate-y-0.5"
            >
              <Image src={telegramIcon} alt="" width={17} height={17} />
            </a>
          )}
          <MagneticCta
            href={SITE.whatsappLink}
            target="_blank"
            rel="noopener"
            className="inline-flex min-h-11 items-center text-base"
          >
            Try it now
          </MagneticCta>
        </div>

        <button
          ref={toggleRef}
          type="button"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="mobile-nav"
          onClick={() => setOpen((v) => !v)}
          className="relative grid h-11 w-11 place-items-center rounded-md text-ink-900 transition-colors hover:bg-ink-900/5 md:hidden"
        >
          <span className="sr-only">Menu</span>
          <span aria-hidden="true" className="relative block h-4 w-5">
            <span
              className={`absolute left-0 right-0 top-0 h-[2px] rounded-full bg-current transition-transform duration-200 ${
                open ? "translate-y-[7px] rotate-45" : ""
              }`}
            />
            <span
              className={`absolute left-0 right-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-current transition-opacity duration-200 ${
                open ? "opacity-0" : "opacity-100"
              }`}
            />
            <span
              className={`absolute left-0 right-0 bottom-0 h-[2px] rounded-full bg-current transition-transform duration-200 ${
                open ? "-translate-y-[7px] -rotate-45" : ""
              }`}
            />
          </span>
        </button>
      </div>

      <AnimatePresence>
        {open && (
          <motion.div
            id="mobile-nav"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="md:hidden"
          >
            <nav
              aria-label="Mobile"
              className="border-t border-ink-900/5 bg-surface-50/95 backdrop-blur-md"
            >
              <ul className="flex flex-col gap-1 px-6 py-4 font-semibold text-base text-ink-700">
                {NAV_LINKS.map((link) => (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      onClick={() => setOpen(false)}
                      className="block min-h-11 rounded-md py-3 transition-colors hover:text-ink-900"
                    >
                      {link.label}
                    </a>
                  </li>
                ))}
                <li className="pt-3">
                  <MagneticCta
                    href={SITE.whatsappLink}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex min-h-11 items-center"
                  >
                    Try it now
                  </MagneticCta>
                </li>
                {SITE.telegramLink && (
                  <li className="pt-3">
                    <MagneticCta
                      href={SITE.telegramLink}
                      target="_blank"
                      rel="noopener"
                      className="inline-flex min-h-11 items-center !bg-ink-900"
                    >
                      Chat on Telegram
                    </MagneticCta>
                  </li>
                )}
              </ul>
            </nav>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.header>
  );
}
