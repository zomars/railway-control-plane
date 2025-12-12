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
import { extractErrorMessage, isImageValidationError } from "@/lib/utils/error-extraction"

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
    // Prevent form from clearing errors on change
    criteriaMode: "all",
    shouldUnregister: false,
  })

  const createMutation = trpcReact.services.create.useMutation({
    onSuccess: async (data) => {
      // Optimistically add the new service to the list immediately
      utils.services.list.setData(undefined, (old) => {
        if (!old) return old
        const railwayEnvId = old[0]?.railwayEnvId || "local-env"
        const newService = {
          id: data.id,
          name: data.name,
          image: data.image,
          railwayServiceId: data.railwayServiceId,
          railwayEnvId,
          status: "STOPPED",
          isControlPlane: false,
          isProtected: false,
          lastDeploymentStatus: null,
          lastDeploymentId: null,
          lastDeploymentUpdatedAt: null,
          lastDeploymentUrl: null,
          lastDeploymentEnv: null,
          remoteCreatedAt: null,
          remoteUpdatedAt: null,
          projectContext: null,
        }
        return [...old, newService].sort((a, b) => a.name.localeCompare(b.name))
      })
      
      // Invalidate and refetch to get real data from Railway
      await utils.services.list.invalidate()
      await utils.services.list.refetch()
      
      setOpen(false)
      form.reset()
      toast.success("Service created")
    },
    onError: (error) => {
      let errorMessage: string | null = null

      // Try to extract from Zod validation errors first
      const zodError = (error.data as any)?.zodError
      if (zodError?.fieldErrors?.image) {
        const imageError = zodError.fieldErrors.image
        const firstError = Array.isArray(imageError) ? imageError[0] : imageError
        errorMessage = extractErrorMessage(firstError)
      }

      // Fallback to error.message if no Zod error found
      if (!errorMessage && error.message) {
        const extracted = extractErrorMessage(error.message)
        
        // Only use extracted message if it's an image validation error
        if (extracted && isImageValidationError(extracted)) {
          errorMessage = extracted
        } else if (isImageValidationError(error.message)) {
          errorMessage = error.message
        }
      }

      // Display error on form field or toast
      if (errorMessage) {
        form.clearErrors("image")
        form.setError("image", {
          type: "server",
          message: errorMessage.trim(),
        }, {
          shouldFocus: false,
        })
      } else if (error.message) {
        toast.error(error.message)
      }
    },
  })

  function onSubmit(values: z.infer<typeof formSchema>) {
    // Clear any previous errors before submitting
    form.clearErrors("image")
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
            Define a new container. It will be provisioned on Railway when you
            start it.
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
                    <Input placeholder="ghcr.io/org/app:tag" {...field} />
                  </FormControl>
                  <FormDescription>
                    Full image references work (e.g. ghcr.io/org/app:tag or
                    nginx:latest). Ensure the image exists in the registry and
                    is publicly accessible, or configure registry credentials in
                    Railway.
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
