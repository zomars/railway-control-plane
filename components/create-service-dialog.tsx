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
import { trpcReact } from "@/lib/trpc/provider"
import { toast } from "sonner"

const formSchema = z.object({
  image: z.string().min(1, "Docker image is required"),
})

export function CreateServiceDialog() {
  const [open, setOpen] = useState(false)
  const utils = trpcReact.useUtils()

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      image: "",
    },
  })

  const createMutation = trpcReact.services.create.useMutation({
    onSuccess: async () => {
      // Await invalidate() to ensure refetch is triggered
      await utils.services.list.invalidate(undefined, { refetchType: 'active' })
      setOpen(false)
      form.reset()
      toast.success("Service created")
    },
  })

  function onSubmit(values: z.infer<typeof formSchema>) {
    createMutation.mutate({
      image: values.image,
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
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Create Service</DialogTitle>
          <DialogDescription>
            Define a new container. It will be provisioned on Railway when you start it.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            <FormField
              control={form.control}
              name="image"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Docker image or registry URL</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="ghcr.io/org/app:tag"
                      {...field}
                    />
                  </FormControl>
                  <FormDescription>
                    Full image references work (e.g. ghcr.io/org/app:tag or nginx:latest). 
                    Ensure the image exists in the registry and is publicly accessible, or configure registry credentials in Railway.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <DialogFooter>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Creating..." : "Create Container"}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
