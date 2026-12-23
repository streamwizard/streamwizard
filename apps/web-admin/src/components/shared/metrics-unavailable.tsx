import { TriangleAlert } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";

/** Above numbers that InfluxDB didn't give. Show those as "—", because a zero reads as "nothing happened". */
export function MetricsUnavailable() {
  return (
    <Alert>
      <TriangleAlert aria-hidden />
      <AlertTitle>Metrics unavailable</AlertTitle>
      <AlertDescription>
        InfluxDB didn&apos;t answer, so a dash below means missing, not zero. Refresh to try again.
      </AlertDescription>
    </Alert>
  );
}
