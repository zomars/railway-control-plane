"use client"

import { useState } from "react"
import { Card } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Play, Square, Lock, Loader2, Globe, Shield, Cpu, Box, Pause, Trash2 } from "lucide-react"
import type { ServiceStatus, ServiceType } from "@prisma/client"
import { trpcReact } from "@/lib/trpc/provider"
import { cn } from "@/lib/utils"
import { toast } from "sonner"

interface ServiceCardProps {
  service: {
    id: string
    name: string
    status: ServiceStatus
    type: ServiceType
    isLocked: boolean
    networkingType: string
    railwayServiceId: string | null
    image?: string | null
    isControlPlane?: boolean
    isProtected?: boolean
    lastDeploymentStatus?: string | null
    lastDeploymentUpdatedAt?: string | null
    lastDeploymentUrl?: string | null
    lastDeploymentEnv?: string | null
    remoteCreatedAt?: string | null
    remoteUpdatedAt?: string | null
    projectContext?: string | null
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
  const [showDeleteDialog, setShowDeleteDialog] = useState(false)

  const startMutation = trpcReact.services.start.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
      toast.success(`Starting ${service.name}`)
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const stopMutation = trpcReact.services.stop.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
      toast.success(`Stopped ${service.name}`)
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const removeMutation = trpcReact.services.remove.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
      toast.success(`Deployment removed for ${service.name}`)
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const deleteMutation = trpcReact.services.delete.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
      toast.success(`Service ${service.name} deleted`)
      setShowDeleteDialog(false)
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const handleStart = () => {
    startMutation.mutate({ id: service.id })
  }

  const handleStop = () => {
    stopMutation.mutate({ id: service.id })
  }

  const handleRemove = () => {
    removeMutation.mutate({ id: service.id })
  }

  const handleDelete = () => {
    deleteMutation.mutate({ id: service.id })
  }

  // Permission Logic
  const canStart = 
    service.status === "STOPPED" || 
    service.status === "ERROR" || 
    service.status === "COMPLETED" ||
    service.status === "ORPHANED"
  
  const isProtected = service.isProtected ?? false
  const canStop = service.status === "ACTIVE" && !isProtected
  const canRemove = (service.status === "ACTIVE" || service.status === "BOOTING") && !!service.railwayServiceId && !isProtected
  const canDelete = !service.isControlPlane && !service.isLocked
  
  const isProvisioning = service.status === "PROVISIONING"
  const isBooting = service.status === "BOOTING"
  const isBusy = isProvisioning || isBooting || service.isLocked || startMutation.isPending || stopMutation.isPending || removeMutation.isPending || deleteMutation.isPending

  // Derived presentation data from live Railway info
  const isControlPlane = service.isControlPlane ?? service.name.toLowerCase().includes("control plane")
  const projectContext = service.projectContext ?? "Unknown"

  const formatDate = (value?: string | null) => {
    if (!value) return "Unknown"
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return "Unknown"
    return date.toLocaleString(undefined, { hour12: false })
  }

  const deploymentStatus = service.lastDeploymentStatus ?? "Unknown"
  const deploymentTimestamp = formatDate(service.lastDeploymentUpdatedAt)
  const deploymentUrl = service.lastDeploymentUrl ?? "Not available"
  const createdAt = formatDate(service.remoteCreatedAt)
  const updatedAt = formatDate(service.remoteUpdatedAt)
  const env = service.lastDeploymentEnv ?? "Unknown"
  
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
              <span>svc_{service.id}</span>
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
        <div className="bg-black/20 rounded-lg p-3 border border-white/5 space-y-1">
          <div className="text-xs text-muted-foreground">Last Deployment</div>
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <span>{deploymentStatus}</span>
            {deploymentTimestamp !== "Unknown" && (
              <span className="text-[11px] text-muted-foreground font-mono">• {deploymentTimestamp}</span>
            )}
          </div>
          <div className="text-[11px] text-muted-foreground font-mono truncate">{deploymentUrl}</div>
          <div className="text-[11px] text-muted-foreground font-mono">Env: {env}</div>
        </div>
        <div className="bg-black/20 rounded-lg p-3 border border-white/5 space-y-1">
          <div className="text-xs text-muted-foreground">Project Context</div>
          <div className="text-sm font-medium font-mono text-zinc-300">{projectContext}</div>
          <div className="text-[11px] text-muted-foreground font-mono">Created: {createdAt}</div>
          <div className="text-[11px] text-muted-foreground font-mono">Updated: {updatedAt}</div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center justify-between pt-2">
        <div className="flex items-center gap-2">
          {service.isControlPlane ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground cursor-not-allowed opacity-70">
              <Square className="h-4 w-4 text-zinc-600" />
              <span>Protected</span>
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              Image: <span className="font-mono text-white/80">{service.image ?? "n/a"}</span>
            </div>
          )}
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

           {isProtected ? (
              <Badge
                variant="outline"
                className="border-yellow-500/30 text-yellow-400 bg-yellow-500/10 h-9 px-3 flex items-center gap-1.5"
              >
                <Shield className="h-4 w-4" />
                Protected
              </Badge>
           ) : (
             <>
               {canStop && (
                  <Button
                    onClick={handleStop}
                    disabled={isBusy}
                    size="sm"
                    variant="outline"
                    className="border-red-900/30 text-red-400 hover:bg-red-950/30 hover:text-red-300 h-9"
                  >
                    <Square className="h-4 w-4 mr-2 fill-current" />
                    Stop
                  </Button>
               )}

               {canRemove && (
                  <Button
                    onClick={handleRemove}
                    disabled={isBusy}
                    size="sm"
                    variant="ghost"
                    className="text-zinc-300 hover:text-white hover:bg-white/10 h-9"
                  >
                    {removeMutation.isPending ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4 mr-2" />
                    )}
                    Remove Deploy
                  </Button>
               )}
             </>
           )}

           {canDelete && (
              <Button
                onClick={() => setShowDeleteDialog(true)}
                disabled={isBusy}
                size="sm"
                variant="ghost"
                className="text-red-400 hover:text-red-300 hover:bg-red-950/30 h-9"
              >
                <Trash2 className="h-4 w-4 mr-2" />
                Delete
              </Button>
           )}
        </div>
      </div>

      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Service</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete <strong>{service.name}</strong>? This action cannot be undone.
              {service.railwayServiceId && " The service will be removed from Railway and the database."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowDeleteDialog(false)}
              disabled={deleteMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Deleting...
                </>
              ) : (
                <>
                  <Trash2 className="h-4 w-4 mr-2" />
                  Delete Service
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
