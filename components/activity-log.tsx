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
          <span>System ready</span>
        </div>
      </CardContent>
    </Card>
  )
}
