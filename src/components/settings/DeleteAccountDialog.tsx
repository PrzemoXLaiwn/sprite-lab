"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

export function DeleteAccountDialog({
  open,
  email,
  hasActiveSubscription,
  onClose,
}: {
  open: boolean;
  email: string;
  hasActiveSubscription: boolean;
  onClose: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const typed = confirmation.trim();
  const confirmed = typed === "DELETE" || typed.toLowerCase() === email.trim().toLowerCase();

  const close = () => {
    if (busy) return;
    setConfirmation("");
    setError("");
    onClose();
  };

  const submit = async () => {
    if (!confirmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: typed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "We couldn't delete your account. Try again.");
      const supabase = createClient();
      await supabase.auth.signOut().catch(() => undefined);
      window.location.assign("/account-deleted");
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't delete your account. Try again.");
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/70" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] max-h-[90vh] w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-red-400/25 bg-[#19223F] p-5 text-[#FFF1E8] shadow-2xl outline-none sm:p-6">
          <Dialog.Close asChild>
            <button type="button" aria-label="Close" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-lg text-[#9AA1CC] hover:bg-white/[0.06] hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </Dialog.Close>
          <Dialog.Title className="pr-10 font-display text-[22px] font-semibold text-white">Delete account</Dialog.Title>
          <Dialog.Description className="mt-2 text-[14px] leading-relaxed text-[#C8CCE8]">
            This is permanent. We delete the account for {email}: profile, sprites, animations, projects, community posts and other personal data.
            {hasActiveSubscription
              ? " Your subscription is cancelled immediately. This does not refund a payment."
              : " If a subscription is still active, we cancel it immediately. This does not refund a payment."}
            {" "}Anonymised payment records stay for tax records. Files that are already in a backup are removed when that backup expires.
          </Dialog.Description>
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label htmlFor="delete-account-confirmation" className="block text-[13px] text-[#C8CCE8]">
              Type DELETE to confirm
              <input
                id="delete-account-confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={busy}
                className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#212B4E] px-3 py-2.5 text-[16px] text-white outline-none focus:border-red-300/60 disabled:opacity-60 sm:text-[14px]"
              />
            </label>
            <p className="mt-1.5 text-[12px] text-[#9AA1CC]">You can also type the email address on this account.</p>
            {error && <p role="alert" className="mt-3 text-[13px] text-[#FFC857]">{error}</p>}
            <div className="mt-5 flex flex-col gap-2">
              <button type="submit" className="btn btn-danger w-full" disabled={!confirmed || busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete my account"}
              </button>
              <button type="button" className="btn btn-secondary w-full" disabled={busy} onClick={close}>
                Keep my account
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
