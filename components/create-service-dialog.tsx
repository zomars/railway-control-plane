"use client"

import { useState } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { z } from "zod"
import { Plus } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { trpcReact } from "@/lib/trpc/provider"
import { toast } from "sonner"

const formSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  image: z.string().min(1, "Docker image is required"),
  port: z.coerce.number().min(1, "Port must be valid"),
  type: z.enum(["WORKER", "JOB"]),
  envVars: z.string().optional(),
})

export function CreateServiceDialog() {
  const [open, setOpen] = useState(false)
  const utils = trpcReact.useUtils()

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: "",
      image: "",
      port: 80,
      type: "WORKER",
      envVars: "",
    },
  })

  const createMutation = trpcReact.services.create.useMutation({
    onSuccess: () => {
      utils.services.list.invalidate()
      setOpen(false)
      form.reset()
      toast.success("Service created")
    },
    onError: (error) => {
      toast.error(`Failed to create service: ${error.message}`)
    },
  })

  function onSubmit(values: z.infer<typeof formSchema>) {
    // Parse Key=Value lines to JSON
    const envJson: Record<string, string> = {}
    if (values.envVars) {
      const lines = values.envVars.split("\n")
      for (const line of lines) {
        const [key, ...valParts] = line.split("=")
        if (key && valParts.length > 0) {
          envJson[key.trim()] = valParts.join("=").trim()
        }
      }
    }

    createMutation.mutate({
      ...values,
      envVars: JSON.stringify(envJson),
    })
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="mr-2 h-4 w-4" />
          New Service
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Create Service</DialogTitle>
          <DialogDescription>
            Define a new service recipe. It will be provisioned on Railway when you start it.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input placeholder="My Service" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-4">
                <FormField
                control={form.control}
                name="image"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Docker Image</FormLabel>
                    <FormControl>
                        <Input placeholder="nginx:latest" {...field} />
                    </FormControl>
                    <FormMessage />
                    </FormItem>
                )}
                />
                <FormField
                control={form.control}
                name="port"
                render={({ field }) => (
                    <FormItem>
                    <FormLabel>Port</FormLabel>
                    <FormControl>
                        <Input type="number" {...field} />
                    </FormControl>
                    <FormMessage />
                    </FormItem>
                )}
                />
            </div>
            
            <FormField
              control={form.control}
              name="type"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Type</FormLabel>
                  <Select onValueChange={field.onChange} defaultValue={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Select a type" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="WORKER">Worker (Long-running)</SelectItem>
                      <SelectItem value="JOB">Job (Run & Stop)</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="envVars"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Environment Variables</FormLabel>
                  <FormControl>
                    <Textarea 
                        placeholder="KEY=VALUE&#10;ANOTHER_KEY=VALUE" 
                        className="font-mono text-xs"
                        {...field} 
                    />
                  </FormControl>
                  <FormDescription>One per line</FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Creating..." : "Create Recipe"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
