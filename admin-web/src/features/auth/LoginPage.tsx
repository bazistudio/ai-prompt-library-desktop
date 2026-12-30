import { Link } from "react-router-dom";
import { ShieldAlert, ArrowLeft } from "lucide-react";
import { useAuth } from "../../app/providers/AuthProvider";
import { Badge, Button, Card } from "../../components/ui/primitives";

export function LoginPage() {
  const auth = useAuth();

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-md space-y-5 p-7">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-300">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-foreground">Admin Sign-In</h1>
            <p className="text-xs text-muted-foreground">Prompty Administrative Console</p>
          </div>
        </div>

        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-amber-200">
              Authentication Not Configured
            </span>
            <Badge variant="warning">Fail-Closed</Badge>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Production identity provider selection (Firebase Auth vs. Google OIDC) is deferred.
            No mock login, hardcoded credentials, or browser-stored bearer tokens are permitted.
          </p>
        </div>

        <div className="space-y-1.5 text-xs text-muted-foreground">
          <div>
            Session status: <span className="font-mono text-foreground">{auth.status}</span>
          </div>
          <div>
            Active adapter: <span className="font-mono text-foreground">{auth.providerName}</span>
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-border">
          <Link to="/">
            <Button variant="secondary" size="sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Return to Console</span>
            </Button>
          </Link>
          <Button variant="primary" size="sm" disabled>
            Sign In (IdP Pending)
          </Button>
        </div>
      </Card>
    </div>
  );
}
