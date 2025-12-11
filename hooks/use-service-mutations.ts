"use client"

import { trpcReact } from "@/lib/trpc/provider"
import { toast } from "sonner"

interface Service {
  id: string
  name: string
  status: string
}

/**
 * Custom hook that encapsulates service mutation logic with optimistic updates
 */
export function useServiceMutations(service: Service, onDeleteSuccess?: () => void) {
  const utils = trpcReact.useUtils()

  /**
   * Creates optimistic update handlers for status-changing mutations
   */
  const createOptimisticStatusUpdate = (newStatus: string) => ({
    onMutate: async () => {
      // Cancel outgoing refetches to avoid overwriting optimistic update
      await utils.services.list.cancel()

      // Snapshot previous value for rollback
      const previous = utils.services.list.getData()

      // Optimistically update status
      utils.services.list.setData(undefined, (old) => {
        if (!old) return old
        return old.map((svc) =>
          svc.id === service.id ? { ...svc, status: newStatus } : svc
        )
      })

      return { previous }
    },
    onError: (err: unknown, variables: unknown, context: { previous?: ReturnType<typeof utils.services.list.getData> } | undefined) => {
      // Rollback optimistic update on error
      if (context?.previous) {
        utils.services.list.setData(undefined, context.previous)
      }
    },
  })

  const startMutation = trpcReact.services.start.useMutation({
    ...createOptimisticStatusUpdate("BOOTING"),
    onSuccess: async () => {
      await utils.services.list.invalidate()
      toast.success(`Starting ${service.name}`)
    },
  })

  const stopMutation = trpcReact.services.stop.useMutation({
    ...createOptimisticStatusUpdate("STOPPING"),
    onSuccess: async () => {
      await utils.services.list.invalidate()
      toast.success(`Stopped ${service.name}`)
    },
  })

  const deleteMutation = trpcReact.services.delete.useMutation({
    onSuccess: async () => {
      await utils.services.list.invalidate()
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
