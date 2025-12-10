"use client"

import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Play, Square, Lock, Loader2, Globe, Shield, Cpu, Box, Pause } from "lucide-react"
import type { ServiceStatus, ServiceType } from "@prisma/client"
import { trpcReact } from "@/lib/trpc/provider"
import { cn } from "@/lib/utils"

interface ServiceCardProps {
  service: {
    id: string
    name: string
    status: ServiceStatus
    type: ServiceType
    isLocked: boolean
    networkingType: string
    railwayServiceId: string | null
  }
}

const statusConfig: Record<ServiceStatus, { label: string; color: string; icon?: any }> = {
  STOPPED: { label: "STOPPED", color: "bg-zinc-800 text-zinc-400 border-zinc-700" },
  PROVISIONING: { label: "PROVISIONING", color: "bg-blue-500/10 text-blue-400 border-blue-500/20" },
  BOOTING: { label: "BOOTING", color: "bg-yellow-500/10 text-yellow-400 border-yellow-500/20" },
  ACTIVE: { label: "ACTIVE", color: "bg-green-500/10 text-green-400 border-green-500/20" },
  COMPLETED: { label: "COMPLETED", color: "bg-green-500/10 text-green-400 border-green-500/20" },
  STOPPING: { label: "STOPPING", color: "bg-red-500/10 text-red-400 border-red-500/20" },
  ERROR: { label: "ERROR", color: "bg-red-900/20 text-red-400 border-red-900/30" },
  ORPHANED: { label: "ORPHANED", color: "bg-orange-900/20 text-orange-400 border-orange-900/30" },
}

export function ServiceCard({ service }: ServiceCardProps) {
  const utils = trpcReact.useUtils()

  const startMutation = trpcReact.services.start.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
    },
  })

  const stopMutation = trpcReact.services.stop.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
    },
  })

  const handleStart = () => {
    startMutation.mutate({ id: service.id })
  }

  const handleStop = () => {
    stopMutation.mutate({ id: service.id })
  }

  // Permission Logic
  const canStart = 
    service.status === "STOPPED" || 
    service.status === "ERROR" || 
    service.status === "COMPLETED" ||
    service.status === "ORPHANED"
  
  const canStop = service.status === "ACTIVE"
  
  const isProvisioning = service.status === "PROVISIONING"
  const isBooting = service.status === "BOOTING"
  const isBusy = isProvisioning || isBooting || service.isLocked

  // Mock data for aesthetic matching
  const isControlPlane = service.name.toLowerCase().includes("control plane")
  const resources = isControlPlane ? "0.1 vCPU, 512 MB" : "4 vCPU, 8 GB"
  const projectContext = isControlPlane ? "Same Project (Local)" : "External (Remote)"
  
  // Icon selection
  const Icon = isControlPlane ? Box : Cpu

  return (
    <div className="group relative bg-[#151921] rounded-xl border border-white/5 hover:border-white/10 transition-colors p-5">
      {/* Top Section */}
      <div className="flex items-start justify-between mb-6">
        <div className="flex gap-4">
          <div className="h-10 w-10 rounded-lg bg-white/5 border border-white/5 flex items-center justify-center text-muted-foreground group-hover:text-white transition-colors">
            <Icon className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 mb-1">
              <h3 className="font-semibold text-base text-white">{service.name}</h3>
              {isControlPlane && (
                <span className="bg-[#2e1065] text-[#a78bfa] text-[10px] font-bold px-1.5 py-0.5 rounded border border-[#5b21b6] tracking-wider uppercase">
                  Control Plane
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
              <span>svc_{service.id.substring(0, 5)}...</span>
              <span className="text-zinc-600">•</span>
              <span className="flex items-center gap-1">
                {service.networkingType === "PUBLIC_INTERNET" ? <Globe className="h-3 w-3" /> : <Shield className="h-3 w-3" />}
                {service.networkingType === "PUBLIC_INTERNET" ? "Public" : "Private Mesh"}
              </span>
            </div>
          </div>
        </div>

        <div className={cn(
          "px-2.5 py-1 rounded text-xs font-medium border flex items-center gap-1.5 uppercase tracking-wide",
          statusConfig[service.status]?.color || "bg-zinc-800 text-zinc-400 border-zinc-700"
        )}>
          {service.status === "ACTIVE" && <span className="relative flex h-1.5 w-1.5 mr-0.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-green-400"></span>
          </span>}
          {service.status}
          {service.isLocked && <Lock className="h-3 w-3 ml-1" />}
        </div>
      </div>

      {/* Info Grid */}
      <div className="grid grid-cols-2 gap-4 mb-6">
        <div className="bg-black/20 rounded-lg p-3 border border-white/5">
          <div className="text-xs text-muted-foreground mb-1">Resources</div>
          <div className="text-sm font-medium font-mono text-zinc-300">{resources}</div>
        </div>
        <div className="bg-black/20 rounded-lg p-3 border border-white/5">
          <div className="text-xs text-muted-foreground mb-1">Project Context</div>
          <div className="text-sm font-medium font-mono text-zinc-300">{projectContext}</div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-2">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-2 text-xs text-muted-foreground cursor-not-allowed opacity-70">
            <Square className="h-4 w-4 text-zinc-600" />
            <span>Protected</span>
          </div>
        </div>

        <div className="flex gap-2">
           {canStart && (
             <Button
                onClick={handleStart}
                disabled={isBusy || startMutation.isPending}
                size="sm"
                className="bg-white text-black hover:bg-zinc-200 h-9 px-4 font-medium"
              >
                {isBusy || startMutation.isPending ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                    <Play className="h-4 w-4 mr-2 fill-current" />
                )}
                {service.railwayServiceId ? "Spin Up" : "Provision"}
              </Button>
           )}

           {canStop && (
              <Button
                onClick={handleStop}
                disabled={isBusy || stopMutation.isPending}
                size="sm"
                variant="outline"
                className="border-red-900/30 text-red-400 hover:bg-red-950/30 hover:text-red-300 h-9"
              >
                <Square className="h-4 w-4 mr-2 fill-current" />
                Stop
              </Button>
           )}
        </div>
      </div>
    </div>
  )
}
