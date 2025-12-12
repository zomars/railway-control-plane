"use client"

import { ServiceCard } from "@/components/service-card"
import { CreateServiceDialog } from "@/components/create-service-dialog"
import { Button } from "@/components/ui/button"
import { LogOut, Layout, Server } from "lucide-react"
import { trpcReact } from "@/lib/trpc/provider"
import { useRouter } from "next/navigation"

export default function HomePage() {
  const router = useRouter()
  
  // Polling optimized for Hobby plan limits (1,000/hour, 10/second)
  // Conditional polling: 5s when services are transitioning (BOOTING/STOPPING), 30s otherwise
  // Fast polling: 5s = 720 requests/hour per user (well under 1,000/hour limit)
  // Normal polling: 30s = 120 requests/hour per user (well under 1,000/hour limit)
  const { data: services, isLoading } = trpcReact.services.list.useQuery(undefined, {
    placeholderData: (previousData) => previousData, // Keep previous data visible during refetch
    refetchInterval: (query) => {
      // Check if any services are transitioning
      const data = query.state.data
      const hasTransitioningServices = data?.some(
        (s) => s.status === "BOOTING" || s.status === "STOPPING"
      )
      return hasTransitioningServices ? 5000 : 30000
    },
  })

  const handleLogout = async () => {
    try {
      await fetch("/api/auth", {
        method: "DELETE",
      })
      router.push("/login")
      router.refresh()
    } catch (error) {
      console.error("Logout failed:", error)
      // Still redirect to login page even if request fails
      router.push("/login")
    }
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
          
          <Button
            onClick={handleLogout}
            variant="outline"
            className="bg-[#10141d] border-white/10 hover:bg-[#151921] gap-2"
          >
            <LogOut className="h-4 w-4" />
            Logout
          </Button>
        </div>

        <div className="space-y-6">
          {/* Main Content - Service Registry */}
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">Service Registry</h2>
            <div className="flex gap-2">
               <CreateServiceDialog />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {isLoading ? (
              <div className="col-span-full text-center py-12 text-muted-foreground">Loading services...</div>
            ) : services && services.length > 0 ? (
              services.map((service) => (
                <ServiceCard key={service.id} service={service} />
              ))
            ) : (
              <div className="col-span-full text-center py-12 bg-[#151921] rounded-xl border border-white/5">
                <Server className="h-10 w-10 mx-auto text-muted-foreground mb-3 opacity-20" />
                <p className="text-muted-foreground mb-4">No services found.</p>
                <CreateServiceDialog />
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  )
}
