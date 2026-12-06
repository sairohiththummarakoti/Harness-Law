import { FileCheck2, FolderOpen, ListChecks, PencilLine, UserRound, Waypoints } from "lucide-react";
import { PublicProductPage, ProductCallout, ProductSection } from "@/components/public-product-page";
import { publicPageMetadata } from "@/lib/seo";
import { getAppUser } from "../auth";

export const dynamic = "force-dynamic";

export const metadata = publicPageMetadata({
  title: "How EB-1A Case Preparation Works | Harness Law",
  description: "See how Harness Law helps you complete an intake, organize evidence, choose criteria, write case sections, and review an EB-1A working draft.",
  path: "/how-it-works",
});

export default async function HowItWorksPage() {
  const user = await getAppUser();
  return <PublicProductPage signedIn={!!user} activePage="how-it-works" eyebrow="HOW HARNESS LAW WORKS" title="Your EB-1A preparation." accent="A clear place to begin." intro="Bring your background, documents, and working draft into one preparation workspace. Harness Law helps you organize the work, keep your sources close, and return to the details that need your attention.">
    <ProductSection title="Start with a guided intake" icon={UserRound}>
      <p>Complete four required steps: your profile, countries, address, and professional field. Your answers carry into your profile so you do not need to enter them again. You can revisit your intake from Overview without starting a new case.</p>
    </ProductSection>
    <ProductSection title="Bring your evidence together" icon={FolderOpen}>
      <p>Add files from your computer, upload a folder, or use an available cloud connection. You can also add evidence later. Give folders clear names so publications, recognition, professional history, and other materials are easy to find as your preparation develops.</p>
    </ProductSection>
    <ProductSection title="Choose the areas to prepare" icon={ListChecks}>
      <p>Use the EB-1A Guide to explore the evidence criteria and select the sections you want to work on. Open a criterion to begin preparing it, or read its requirements first. Your selection organizes the workspace; it does not determine whether you qualify.</p>
    </ProductSection>
    <ProductSection title="Write with your sources nearby" icon={PencilLine}>
      <p>Connect relevant evidence and write your own sections. Keep the facts you are describing linked to their source material, then revise your wording as you review. Personal AI drafting is not connected; the text you prepare stays in your hands.</p>
    </ProductSection>
    <ProductSection title="Review and assemble a working draft" icon={FileCheck2}>
      <p>Choose the sections to include in your case draft and check the evidence, claims, and open questions. Review &amp; download brings the remaining preparation tasks together. Download a working draft for your own review or a discussion with your immigration attorney.</p>
    </ProductSection>
    <ProductSection title="Pick up where you left off" icon={Waypoints}>
      <p>Overview gives you a starting point when you return. Visit your profile, evidence library, and selected sections from the workspace navigation. Check the save status before leaving, and use the next-step prompts to decide what to work on next.</p>
    </ProductSection>
    <ProductCallout title="Explore before sharing personal information" href="/evidence-organizer" label="See the evidence organizer">
      <p>The fictional sample lets you try the preparation flow without signing in. Its people, documents, and claims are illustrative. Your personal workspace is separate, and a completed preparation step is never a prediction of approval or a filed petition.</p>
    </ProductCallout>
  </PublicProductPage>;
}
