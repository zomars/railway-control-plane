"use client"

import { ServiceCard } from "@/components/service-card"
import { Button } from "@/components/ui/button"
import { RefreshCw } from "lucide-react"
import { trpcReact } from "@/lib/trpc/provider"

export default function HomePage() {
  const { data: services, isLoading } = trpcReact.services.list.useQuery()
  const utils = trpcReact.useUtils()

  const syncMutation = trpcReact.services.sync.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
    },
  })

  const handleSync = () => {
    syncMutation.mutate()
  }

  return (
    <main className="min-h-screen bg-background p-8">
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-4xl font-bold text-balance">Railway Control Plane</h1>
            <p className="text-muted-foreground mt-2">Manage your Railway services from a single dashboard</p>
          </div>
          <Button onClick={handleSync} disabled={syncMutation.isPending}>
            <RefreshCw className={`h-4 w-4 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
            Sync Services
          </Button>
        </div>

        {isLoading ? (
          <div className="text-center py-12 text-muted-foreground">Loading services...</div>
        ) : services && services.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {services.map((service) => (
              <ServiceCard key={service.id} service={service} />
            ))}
          </div>
        ) : (
          <div className="text-center py-12">
            <p className="text-muted-foreground mb-4">No services found. Sync with Railway to get started.</p>
            <Button onClick={handleSync} disabled={syncMutation.isPending}>
              <RefreshCw className={`h-4 w-4 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
              Sync Now
            </Button>
          </div>
        )}
      </div>
    </main>
  )
}
