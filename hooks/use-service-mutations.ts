"use client"

import { trpcReact } from "@/lib/trpc/provider"
import { toast } from "sonner"

interface Service {
  id: string
  name: string
  status: string
}

/**
 * Custom hook that encapsulates service mutation logic
 */
export function useServiceMutations(service: Service, onDeleteSuccess?: () => void) {
  const utils = trpcReact.useUtils()

  const startMutation = trpcReact.services.start.useMutation({
    onSuccess: async () => {
      // Invalidate and refetch to get updated status
      await utils.services.list.invalidate(undefined, { refetchType: 'active' })
      await utils.services.list.refetch()
      toast.success(`Started ${service.name}`)
    },
  })

  const stopMutation = trpcReact.services.stop.useMutation({
    onSuccess: async () => {
      // Invalidate and refetch to get updated status
      await utils.services.list.invalidate(undefined, { refetchType: 'active' })
      await utils.services.list.refetch()
      toast.success(`Stopped ${service.name}`)
    },
  })

  const deleteMutation = trpcReact.services.delete.useMutation({
    onSuccess: async () => {
      // Invalidate and refetch to remove deleted service
      await utils.services.list.invalidate(undefined, { refetchType: 'active' })
      await utils.services.list.refetch()
      toast.success(`Service ${service.name} deleted`)
      onDeleteSuccess?.()
    },
  })

  return {
    start: {
      ...startMutation,
      mutate: () => startMutation.mutate({ id: service.id }),
    },
    stop: {
      ...stopMutation,
      mutate: () => stopMutation.mutate({ id: service.id }),
    },
    delete: {
      ...deleteMutation,
      mutate: () => deleteMutation.mutate({ id: service.id }),
    },
  }
}
