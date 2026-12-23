"use client"

import { useEffect } from "react"
import { AlertTriangle, RefreshCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { InlineAlert } from "@/components/shared/inline-alert"

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  useEffect(() => {
    // Raw error text goes to the console only, never on screen.
    console.error("Global Error Boundary caught:", error)
  }, [error])

  return (
    <div className="flex min-h-screen items-center justify-center p-4 bg-muted/20">
      <Card className="w-full max-w-md shadow-lg border-destructive/20">
        <CardHeader className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 mb-4">
            <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden="true" />
          </div>
          <CardTitle className="text-xl">Something went wrong</CardTitle>
        </CardHeader>
        <CardContent>
          <InlineAlert
            variant="error"
            message="Something went wrong. Tap Try again. Your data is safe."
          />
        </CardContent>
        <CardFooter className="flex justify-center pt-4 border-t">
          <Button onClick={() => reset()} variant="default" size="lg">
            <RefreshCcw className="mr-2 h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        </CardFooter>
      </Card>
    </div>
  )
}
