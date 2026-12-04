import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Account deleted — SpriteLab",
  robots: { index: false, follow: false },
};

export default function AccountDeletedPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#131A31] px-4 text-[#FFF1E8]">
      <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#19223F] p-8">
        <h1 className="font-display text-[22px] font-semibold text-white">Your account is deleted</h1>
        <p className="mt-3 text-[14px] leading-relaxed text-[#C8CCE8]">
          Your profile, sprites, projects and other personal data have been removed, and an active subscription was cancelled.
          That cancellation does not refund a payment. Anonymised payment records stay for the period in the privacy policy.
        </p>
        <p className="mt-3 text-[14px] leading-relaxed text-[#A7ADD4]">
          If a charge still looks wrong, email support@sprite-lab.com with the date and amount.
        </p>
        <div className="mt-6">
          <Link href="/" className="btn btn-secondary">
            Back to SpriteLab
          </Link>
        </div>
      </div>
    </main>
  );
}
