import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Workspace from "./workspace/Workspace";
import "./workspace/styles.css";
const client = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 10000, refetchOnWindowFocus: true },
  },
});
export default function App() {
  return (
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>
  );
}
