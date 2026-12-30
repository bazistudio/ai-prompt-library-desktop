import { Link } from "react-router-dom";
import { Clock, FileQuestion } from "lucide-react";
import { Badge, Button, PageHeader } from "../ui/primitives";
import { EmptyState } from "../feedback/States";

export function PlannedFeaturePage({
  title,
  description,
  stageLabel = "Planned",
  isDeferred = false,
}: {
  title: string;
  description: string;
  stageLabel?: string;
  isDeferred?: boolean;
}) {
  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        breadcrumbs={[{ label: "Overview", to: "/" }, { label: title }]}
        actions={
          <Badge variant={isDeferred ? "warning" : "neutral"}>
            {isDeferred ? "Deferred by Policy" : stageLabel}
          </Badge>
        }
      />

      <EmptyState
        title={`${title} — Not Available Yet`}
        description="This section is intentionally unimplemented in Stage 2B. No fabricated records, placeholder totals, or mock actions are shown."
        icon={<Clock className="h-5 w-5" />}
      />
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="py-12">
      <EmptyState
        title="404 — Page Not Found"
        description="The requested administrative route does not exist in the Prompty Admin Console."
        icon={<FileQuestion className="h-5 w-5" />}
        action={
          <Link to="/">
            <Button variant="primary" size="sm">
              Return to Overview
            </Button>
          </Link>
        }
      />
    </div>
  );
}
