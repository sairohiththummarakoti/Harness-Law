import Landing from "./landing";
import { getAppUser } from "./auth";
import { publicPageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata = {
  ...publicPageMetadata({
    title: "Harness Law | EB-1A Case Preparation",
    description: "Build your EB-1A profile, organize evidence, and prepare an editable working draft in one workspace. Explore Harness Law and build with confidence.",
    path: "/",
  }),
  verification: { google: "FKcLKHsjU9fLST3jOGkNMFsl4ugfTa231rh0MxRhcqY" },
};

export default async function Home() {
  const user = await getAppUser();
  return <Landing signedIn={!!user} />;
}
