import { Cloud, FileInput, FolderOpen, Link2, PencilLine, SearchCheck } from "lucide-react";
import Link from "next/link";
import { PublicProductPage, ProductCallout, ProductSection } from "@/components/public-product-page";
import { publicPageMetadata } from "@/lib/seo";

export const metadata = publicPageMetadata({
  title: "EB-1A Evidence Organizer | Harness Law",
  description: "Organize EB-1A preparation documents in folders, upload files, reuse existing evidence, and keep sources connected to the sections you are preparing.",
  path: "/evidence-organizer",
});

export default function EvidenceOrganizerPage() {
  return <PublicProductPage activePage="evidence-organizer" eyebrow="YOUR EVIDENCE LIBRARY" title="Every document has context." accent="Keep the pieces connected." intro="An EB-1A preparation workspace can bring together years of material. Harness Law gives you a folder-based evidence library, so you can find a document, understand where it belongs, and use it while developing your case.">
    <ProductSection title="Start with a structure you recognize" icon={FolderOpen}>
      <p>Create folders around the material you have, such as publications, awards, or employment history. Upload supported files individually or choose Upload folder to retain the folder structure. Clear names help you recognize a source before opening it.</p>
    </ProductSection>
    <ProductSection title="Reuse a file you have already added" icon={FileInput}>
      <p>Where a form offers Browse Evidence, choose existing files from your library instead of uploading the same material again. Select or unselect multiple files using checkboxes. New documents uploaded through the form-import flow are also saved in Evidence.</p>
    </ProductSection>
    <ProductSection title="Keep documents connected to your work" icon={Link2}>
      <p>Associate a source with the relevant criterion sections as you prepare them. One document may be useful in more than one place. Keeping a shared source identity helps you revisit the material behind a statement without maintaining separate uploads for each section.</p>
    </ProductSection>
    <ProductSection title="Manage your Harness Law copies" icon={PencilLine}>
      <p>Use the file and folder menus to rename, move, or delete items in your library. Review the deletion message before confirming. For imported cloud files, these actions manage Harness Law copies; they do not rename or delete the originals in your drive.</p>
    </ProductSection>
    <ProductSection title="Bring in an available cloud location" icon={Cloud}>
      <p>When a provider is available, connect a location and give it a useful name. Cloud locations appear as their own folders. Connections use read-only access, and Harness Law limits browsing to the location you select. Provider availability and authorization requirements are shown in the connection flow.</p>
    </ProductSection>
    <ProductSection title="Review what a document actually supports" icon={SearchCheck}>
      <p>A stored file is a source to review, not a verified claim. Check its contents against the statements in your draft. If you use a document to suggest form answers, review the suggestions before applying them. Uploading a file alone does not establish eligibility.</p>
    </ProductSection>
    <ProductCallout title="Make organization part of your preparation" href="/workspace?sample=1" label="Explore the sample">
      <p>Try the library with fictional documents first, then bring your own material into a signed-in workspace. See <Link href="/how-it-works">how the full preparation flow works</Link> to connect evidence organization with intake, criterion sections, and a working draft for review.</p>
    </ProductCallout>
  </PublicProductPage>;
}
