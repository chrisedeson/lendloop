"use client";

import { useQuery } from "convex/react";
import LoanActions from "@/components/LoanActions";
import LoanCard from "@/components/LoanCard";
import SignedInOnly from "@/components/SignedInOnly";
import { Empty, Loading, PageTitle } from "@/components/ui";
import { api } from "@/convex/_generated/api";

export default function IncomingRequestsPage() {
  return (
    <SignedInOnly>
      <PageTitle
        title="Incoming requests"
        subtitle="Requests to borrow your tools, and loans in progress."
      />
      <IncomingRequests />
    </SignedInOnly>
  );
}

function IncomingRequests() {
  const loans = useQuery(api.loans.incoming);
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) return <Empty>No requests for your tools yet.</Empty>;
  return (
    <div className="space-y-3">
      {loans.map((loan) => (
        <LoanCard
          key={loan._id}
          loan={loan}
          perspective="lender"
          actions={
            loan.status === "requested" ? (
              <LoanActions loanId={loan._id} actions={["approve", "decline"]} />
            ) : loan.status === "approved" ? (
              <LoanActions loanId={loan._id} actions={["markReturned"]} />
            ) : null
          }
        />
      ))}
    </div>
  );
}
