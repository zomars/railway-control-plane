import { GraphQLClient } from "graphql-request"

export function createRailwayClient() {
  const token = process.env.RAILWAY_API_TOKEN

  if (!token) {
    throw new Error("RAILWAY_API_TOKEN environment variable is required")
  }

  return new GraphQLClient("https://backboard.railway.app/graphql/v2", {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
  })
}
