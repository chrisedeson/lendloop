"use client";

import { useQuery } from "convex/react";
import LoanActions from "@/components/LoanActions";
import LoanCard from "@/components/LoanCard";
import SignedInOnly from "@/components/SignedInOnly";
import { Empty, Loading, PageTitle } from "@/components/ui";
import { api } from "@/convex/_generated/api";

export default function MyRequestsPage() {
  return (
    <SignedInOnly>
      <PageTitle title="My requests" subtitle="Things you asked to borrow." />
      <MyRequests />
    </SignedInOnly>
  );
}

function MyRequests() {
  const loans = useQuery(api.loans.myRequests);
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) {
    return <Empty>No requests yet. Find something under Browse tools.</Empty>;
  }
  return (
    <div className="space-y-3">
      {loans.map((loan) => (
        <LoanCard
          key={loan._id}
          loan={loan}
          perspective="borrower"
          actions={
            loan.status === "requested" && (
              <LoanActions loanId={loan._id} actions={["cancel"]} />
            )
          }
        />
      ))}
    </div>
  );
}
