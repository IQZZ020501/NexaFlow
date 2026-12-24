import { ApplicationApiDocumentation } from "@/components/apps/api-documentation"

export function AgentApiDocumentation({ agentId }: { agentId: string }) {
  return (
    <ApplicationApiDocumentation
      key={agentId}
      applicationId={agentId}
      type="agent"
    />
  )
}
