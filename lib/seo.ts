import type { Metadata } from "next";

export const SITE_ORIGIN = "https://harnesslaw.ai";

/** Public marketing pages opt in to indexing; account routes inherit noindex. */
export function publicPageMetadata({ title, description, path }: {
  title: string;
  description: string;
  path: string;
}): Metadata {
  const url = new URL(path, SITE_ORIGIN).toString();
  const image = `${SITE_ORIGIN}/images/harness-horizon.webp`;

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      locale: "en_US",
      siteName: "Harness Law",
      title,
      description,
      url,
      images: [{ url: image, alt: "Harness Law — build with confidence" }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: image, alt: "Harness Law — build with confidence" }],
    },
  };
}
