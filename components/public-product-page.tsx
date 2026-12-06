import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import styles from "./public-product-page.module.css";

type PublicProductPageProps = {
  activePage: "how-it-works" | "evidence-organizer";
  eyebrow: string;
  title: string;
  accent: string;
  intro: string;
  signedIn?: boolean;
  children: ReactNode;
};

export function PublicProductPage({ activePage, eyebrow, title, accent, intro, signedIn = false, children }: PublicProductPageProps) {
  const brandHref = signedIn ? "/workspace" : "/";
  const brandLabel = signedIn ? "Harness Law workspace" : "Harness Law home";
  return <div className={styles.page}>
    <a className={styles.skipLink} href="#main-content">Skip to content</a>
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <a href={brandHref} className={styles.brand} aria-label={brandLabel}><BrandLogo inverse /></a>
        <nav aria-label="Main navigation" className={styles.navigation}>
          <a href="/how-it-works" aria-current={activePage === "how-it-works" ? "page" : undefined}>How it works</a>
          <a href="/evidence-organizer" aria-current={activePage === "evidence-organizer" ? "page" : undefined}>Evidence organizer</a>
        </nav>
        <a href="/signin" className={styles.signIn}>Sign in</a>
      </div>
    </header>
    <main id="main-content">
      <section className={styles.hero} aria-labelledby="page-title">
        <div className={styles.heroInner}>
          <p className={styles.eyebrow}>{eyebrow}</p>
          <h1 id="page-title">{title}<span>{accent}</span></h1>
          <p className={styles.intro}>{intro}</p>
          <div className={styles.heroActions}><a href="/signup" className={styles.primaryButton}>Build with confidence</a><a href="/workspace?sample=1" className={styles.sampleLink}>Explore the fictional sample</a></div>
        </div>
      </section>
      <div className={styles.content}>{children}</div>
    </main>
    <footer className={styles.footer}>
      <div className={styles.footerInner}>
        <a href={brandHref} className={styles.brand} aria-label={brandLabel}><BrandLogo inverse /></a>
        <nav aria-label="Footer navigation"><a href="/how-it-works">How it works</a><a href="/evidence-organizer">Evidence organizer</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav>
        <p>A preparation workspace. Not legal advice, an eligibility decision, or a filing service.</p>
      </div>
    </footer>
  </div>;
}

export function ProductSection({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  return <section className={styles.section}><div className={styles.sectionHeading}><span className={styles.icon}><Icon size={23} aria-hidden="true" /></span><h2>{title}</h2></div>{children}</section>;
}

export function ProductCallout({ title, children, href, label }: { title: string; children: ReactNode; href: string; label: string }) {
  return <aside className={styles.callout}><div><h2>{title}</h2>{children}</div><a href={href} className={styles.secondaryButton}>{label}</a></aside>;
}
