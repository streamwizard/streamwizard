import { LegalNotice } from "@/components/legal/legal-notice";
import { LegalTabs } from "@/components/legal/legal-tabs";
import Link from "next/link";
import { GenZContact } from "./privacy-policy/genz/contact";
import { GenZCookies } from "./privacy-policy/genz/cookies";
import { GenZDataRetention } from "./privacy-policy/genz/data-retention";
import { GenZInternationalTransfers } from "./privacy-policy/genz/international-transfers";
import { GenZPolicyChanges } from "./privacy-policy/genz/policy-changes";
import { GenZThirdParties } from "./privacy-policy/genz/third-parties";
import { GenZWhatWeCollect } from "./privacy-policy/genz/what-we-collect";
import { GenZWhoWeAre } from "./privacy-policy/genz/who-we-are";
import { GenZWhyWeProcess } from "./privacy-policy/genz/why-we-process";
import { GenZYourRights } from "./privacy-policy/genz/your-rights";
import { Contact } from "./privacy-policy/normal/contact";
import { Cookies } from "./privacy-policy/normal/cookies";
import { DataRetention } from "./privacy-policy/normal/data-retention";
import { InternationalTransfers } from "./privacy-policy/normal/international-transfers";
import { PolicyChanges } from "./privacy-policy/normal/policy-changes";
import { ThirdParties } from "./privacy-policy/normal/third-parties";
import { WhatWeCollect } from "./privacy-policy/normal/what-we-collect";
import { WhoWeAre } from "./privacy-policy/normal/who-we-are";
import { WhyWeProcess } from "./privacy-policy/normal/why-we-process";
import { YourRights } from "./privacy-policy/normal/your-rights";

// Each section has its own file, once per version: change both.

const LAST_UPDATED = "1 January 2027";

function NormalContent() {
  return (
    <>
      <h1 className="text-4xl font-bold mb-2">Privacy Policy</h1>
      <p className="text-sm text-muted-foreground mb-12">
        Last updated: {LAST_UPDATED}
      </p>

      <WhoWeAre />
      <WhatWeCollect />
      <WhyWeProcess />
      <ThirdParties />
      <DataRetention />
      <YourRights />
      <Cookies />
      <InternationalTransfers />
      <PolicyChanges />
      <Contact />

      <LegalNotice variant="normal" />

      <div className="mt-16 pt-8 border-t border-border">
        <Link
          href="/terms-of-service"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
        >
          Read our Terms of Service →
        </Link>
      </div>
    </>
  );
}

function GenZContent() {
  return (
    <>
      <h1 className="text-4xl font-bold mb-2">Privacy Policy 🔒</h1>
      <p className="text-sm text-muted-foreground mb-12">
        last updated: {LAST_UPDATED} (yes we actually update it fr)
      </p>

      <GenZWhoWeAre />
      <GenZWhatWeCollect />
      <GenZWhyWeProcess />
      <GenZThirdParties />
      <GenZDataRetention />
      <GenZYourRights />
      <GenZCookies />
      <GenZInternationalTransfers />
      <GenZPolicyChanges />
      <GenZContact />

      <LegalNotice variant="genz" />

      <div className="mt-16 pt-8 border-t border-border">
        <Link
          href="/terms-of-service"
          className="text-sm text-muted-foreground hover:text-foreground transition-colors underline underline-offset-4"
        >
          Read our Terms of Service →
        </Link>
      </div>
    </>
  );
}

export function PrivacyPolicyContent() {
  return <LegalTabs normal={<NormalContent />} genz={<GenZContent />} />;
}
