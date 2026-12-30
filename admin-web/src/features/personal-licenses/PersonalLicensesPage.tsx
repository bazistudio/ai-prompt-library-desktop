import { KeyRound, Laptop, CalendarClock, ShieldCheck, Lock } from "lucide-react";
import { Badge, Card, PageHeader } from "../../components/ui/primitives";

export function PersonalLicensesPage() {
  const lockedPolicy = [
    {
      icon: <Laptop className="h-4 w-4 text-accent" />,
      title: "Single-Device Policy",
      detail: "Exactly 1 activated computer per personal or friends license, enforced by the backend.",
    },
    {
      icon: <CalendarClock className="h-4 w-4 text-accent" />,
      title: "Custom Validity",
      detail: "Validity period (lifetime, fixed expiry date, or custom duration) selected at issuance time.",
    },
    {
      icon: <ShieldCheck className="h-4 w-4 text-accent" />,
      title: "Offline Cryptographic Verification",
      detail: "Signed with a dedicated personal/friends signing-key identity and verified offline by Prompty.",
    },
    {
      icon: <Lock className="h-4 w-4 text-accent" />,
      title: "Strict Commercial Separation",
      detail: "Completely separate from commercial customer licensing; private signing keys never enter browser code or the desktop installer.",
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Personal & Friends Licenses"
        description="Dedicated private license-management channel for personal use and trusted friends."
        breadcrumbs={[
          { label: "Overview", to: "/" },
          { label: "Personal & Friends Licenses" },
        ]}
        actions={<Badge variant="info">Planned — Stage 2D</Badge>}
      />

      <Card className="border-amber-500/30 bg-amber-500/5 space-y-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <KeyRound className="h-4 w-4 text-amber-300" />
          <span>Backend Signing & Issuance Not Implemented Yet</span>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">
          In Stage 2B, this section documents the locked Personal &amp; Friends license policy.
          License generation, signing, activation, and revocation will be enabled only after the
          trusted backend signing and one-device enforcement endpoints are implemented and audited.
        </p>
      </Card>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {lockedPolicy.map((item) => (
          <Card key={item.title} className="flex items-start gap-3">
            <div className="mt-0.5 rounded-lg border border-border bg-muted p-2 shrink-0">
              {item.icon}
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">{item.title}</h3>
              <p className="text-xs text-muted-foreground leading-relaxed">{item.detail}</p>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
