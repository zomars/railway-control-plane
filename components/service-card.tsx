"use client"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Play, Square, Lock } from "lucide-react"
import type { ServiceStatus } from "@prisma/client"
import { trpcReact } from "@/lib/trpc/provider"

interface ServiceCardProps {
  service: {
    id: string
    name: string
    status: ServiceStatus
    isLocked: boolean
    networkingType: string
  }
}

const statusColors: Record<ServiceStatus, string> = {
  STOPPED: "bg-muted text-muted-foreground",
  BOOTING: "bg-chart-4 text-black",
  ACTIVE: "bg-chart-1 text-white",
  STOPPING: "bg-chart-5 text-white",
  ERROR: "bg-destructive text-destructive-foreground",
  ORPHANED: "bg-yellow-500 text-white",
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

  const canStart = service.status === "STOPPED" || service.status === "ERROR"
  const canStop = service.status === "ACTIVE"

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              {service.name}
              {service.isLocked && <Lock className="h-4 w-4 text-muted-foreground" />}
            </CardTitle>
            <CardDescription>{service.networkingType}</CardDescription>
          </div>
          <Badge className={statusColors[service.status]}>{service.status}</Badge>
        </div>
      </CardHeader>
      <CardContent>
        <div className="flex gap-2">
          <Button
            onClick={handleStart}
            disabled={!canStart || service.isLocked || startMutation.isPending}
            size="sm"
            variant="outline"
          >
            <Play className="h-4 w-4 mr-2" />
            Start
          </Button>
          <Button
            onClick={handleStop}
            disabled={!canStop || service.isLocked || stopMutation.isPending}
            size="sm"
            variant="outline"
          >
            <Square className="h-4 w-4 mr-2" />
            Stop
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
