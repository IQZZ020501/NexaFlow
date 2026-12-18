import { ApplicationApiDocumentation } from "@/components/apps/api-documentation"

export function WorkflowApiDocumentation({
  workflowId,
}: {
  workflowId: string
}) {
  return (
    <ApplicationApiDocumentation
      key={workflowId}
      applicationId={workflowId}
      type="workflow"
    />
  )
}
