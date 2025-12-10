"use client"

import { ServiceCard } from "@/components/service-card"
import { CreateServiceDialog } from "@/components/create-service-dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { ActivityLog } from "@/components/activity-log"
import { RefreshCw, Shield, Layout, Server } from "lucide-react"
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
    <main className="min-h-screen bg-[#0B0E14] text-foreground p-6 font-sans">
      <div className="max-w-[1600px] mx-auto space-y-8">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-white/5 pb-6">
          <div className="flex items-center gap-4">
            <div className="h-10 w-10 bg-purple-600 rounded-lg flex items-center justify-center shadow-lg shadow-purple-900/20">
              <Layout className="h-6 w-6 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">Control Plane</h1>
              <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono mt-0.5">
                <span>env:</span>
                <span className="text-foreground">production (railway)</span>
              </div>
            </div>
          </div>
          
          <Badge variant="outline" className="bg-[#10141d] border-green-900/30 text-green-400 gap-1.5 py-1.5 px-3 rounded-full font-mono text-xs">
            <Shield className="h-3 w-3" />
            Suicide Prevention: Active
          </Badge>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main Content - Service Registry */}
          <div className="lg:col-span-2 space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Service Registry</h2>
              <div className="flex gap-2">
                 <CreateServiceDialog />
                <Button 
                    onClick={handleSync} 
                    disabled={syncMutation.isPending} 
                    variant="outline"
                    size="sm"
                    className="bg-[#151921] border-white/10 hover:bg-white/5 text-muted-foreground"
                >
                    <RefreshCw className={`h-3.5 w-3.5 mr-2 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                    Sync Status
                </Button>
              </div>
            </div>

            <div className="space-y-4">
              {isLoading ? (
                <div className="text-center py-12 text-muted-foreground">Loading services...</div>
              ) : services && services.length > 0 ? (
                services.map((service) => (
                  <ServiceCard key={service.id} service={service} />
                ))
              ) : (
                <div className="text-center py-12 bg-[#151921] rounded-xl border border-white/5">
                  <Server className="h-10 w-10 mx-auto text-muted-foreground mb-3 opacity-20" />
                  <p className="text-muted-foreground mb-4">No services found.</p>
                  <Button onClick={handleSync} variant="outline" className="bg-transparent border-white/10">
                    Sync Now
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Right Sidebar - System Activity Log */}
          <div className="lg:col-span-1">
             <ActivityLog />
          </div>
        </div>
      </div>
    </main>
  )
}
