"use client"

import { useRef } from "react"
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
  
  // Track optimistic status to merge intelligently on refetches
  const optimisticStatusRef = useRef<{ status: string; shouldKeepOptimistic: (serverStatus: string) => boolean } | null>(null)

  /**
   * Merge function that preserves optimistic status if server data is stale
   * This is called whenever query data is updated (from refetches or polling)
   */
  const mergeWithOptimistic = (
    serverData: ReturnType<typeof utils.services.list.getData>
  ): ReturnType<typeof utils.services.list.getData> => {
    if (!serverData || !optimisticStatusRef.current) {
      return serverData
    }

    const { status: optimisticStatus, shouldKeepOptimistic } = optimisticStatusRef.current

    return serverData.map((serverSvc) => {
      // If this is the service we just mutated
      if (serverSvc.id === service.id) {
        const serverStatus = serverSvc.status
        
        // If server status is stale (doesn't reflect our operation), keep optimistic status
        if (shouldKeepOptimistic(serverStatus)) {
          return { ...serverSvc, status: optimisticStatus }
        }
        // Otherwise, accept server status (operation completed or in progress)
        // Clear optimistic status ref since server has caught up
        optimisticStatusRef.current = null
      }
      
      return serverSvc
    })
  }

  /**
   * Creates optimistic update handlers for status-changing mutations
   * with intelligent merge logic to preserve optimistic updates until server confirms
   */
  const createOptimisticStatusUpdate = (
    optimisticStatus: string,
    shouldKeepOptimistic: (serverStatus: string) => boolean
  ) => ({
    onMutate: async () => {
      // Cancel outgoing refetches to avoid overwriting optimistic update
      await utils.services.list.cancel()

      // Snapshot previous value for rollback
      const previous = utils.services.list.getData()

      // Store optimistic status for merge logic
      optimisticStatusRef.current = { status: optimisticStatus, shouldKeepOptimistic }

      // Optimistically update status
      utils.services.list.setData(undefined, (old) => {
        if (!old) return old
        return old.map((svc) =>
          svc.id === service.id ? { ...svc, status: optimisticStatus } : svc
        )
      })

      return { previous }
    },
    onError: (err: unknown, variables: unknown, context: { previous?: ReturnType<typeof utils.services.list.getData> } | undefined) => {
      // Rollback optimistic update on error
      optimisticStatusRef.current = null
      if (context?.previous) {
        utils.services.list.setData(undefined, context.previous)
      }
    },
    onSuccess: async () => {
      // Invalidate to trigger immediate refetch
      // The refetch will complete and update the query data
      // Merge logic will be applied through the query's data flow
      await utils.services.list.invalidate()
    },
  })

  /**
   * Status transition rules for START operation (optimistic: "BOOTING")
   * Keep "BOOTING" if server returns "STOPPED" (server hasn't updated yet)
   * Accept server status if it shows operation in progress or completed
   */
  const shouldKeepOptimisticForStart = (serverStatus: string): boolean => {
    // Keep optimistic "BOOTING" if server still shows "STOPPED" (stale)
    return serverStatus === "STOPPED"
  }

  /**
   * Status transition rules for STOP operation (optimistic: "STOPPING")
   * Keep "STOPPING" if server returns "ACTIVE" or "BOOTING" (server hasn't updated yet)
   * Accept server status if it shows operation completed
   */
  const shouldKeepOptimisticForStop = (serverStatus: string): boolean => {
    // Keep optimistic "STOPPING" if server still shows active states (stale)
    return serverStatus === "ACTIVE" || serverStatus === "BOOTING"
  }

  const startMutation = trpcReact.services.start.useMutation({
    ...createOptimisticStatusUpdate("BOOTING", shouldKeepOptimisticForStart),
    onSuccess: async () => {
      toast.success(`Starting ${service.name}`)
    },
  })

  const stopMutation = trpcReact.services.stop.useMutation({
    ...createOptimisticStatusUpdate("STOPPING", shouldKeepOptimisticForStop),
    onSuccess: async () => {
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
