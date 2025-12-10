import { Terminal } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

export function ActivityLog() {
  return (
    <Card className="h-full flex flex-col bg-card border-border">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium flex items-center gap-2">
          <Terminal className="h-4 w-4" />
          System Activity Log
        </CardTitle>
      </CardHeader>
      <CardContent className="flex-1 flex flex-col relative min-h-[500px]">
        <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm italic font-mono">
          Waiting for events...
        </div>
        
        <div className="mt-auto pt-4 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
          <span>Listening for Webhooks...</span>
          <span className="flex items-center gap-1.5 text-green-500">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-500 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
            </span>
            Connected
          </span>
        </div>
      </CardContent>
    </Card>
  )
}
