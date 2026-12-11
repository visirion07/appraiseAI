we are trying to create a workflow for property appraiser. I have an existing software and creds to login and learn and reverse engg. There are 2 type of people on field agents and in office valuers. The on field agents work is to go to the field and collect data while in offfice ones analyze the data and create a property appraiser report.

URL of the software - https://krishti.real-appraiser.com/

USE the following secrets from env file based on agent type 

FIELD_AGENT_VIEW_EMAIL_ID=
FIELD_AGENT_VIEW_PASS=
INOFFICE_AGENT_VIEW_EMAIL_ID=
INOFFICE_AGENT_VIEW_PASS=

NEVER EVER DO A WRITE ACTION on the SOFTWARE WHEN EXPLORING.


The way it works is:

1. We get an email with some details and docs to do a property appraiser task.
2. the inoffice agent sees the email and creates a "Case document" based on prop type, requester type(who requested it), etc. Might be other things as well which we have to explore.
3. the inoffice agent then assigns it to one of the on field agent (FIRST STATUS ASSIGNED). The onfield agent can accept (STATUS ACCEPTED) or switch it. When switched th ein office agent will again try to assign it . Might be the same guy after conversation or somebody else.
4. The on field agent then goes to the property and does the physical inspection and starts filling up the doc. (STATUS PHYSICAL VERIFICATION IN PROGRESS).
5. Then the on field agent submits (DOCUMENT RECEIVED STATUS)it and ticket gets assigned to the in office agent who created case doc or somebody else in the office.
6. Then the report is created and is submitted. 


# GOAL
GOAL - Create a forge app for propery appraiser firm where on field, in office agents come together to work on property approiser cases with help of Rove. Cases are received on email and are then processed. 

Proposed breakdown:

0. Admin adds all on field agents (with their "area" assigned), in office people with other attributes like shift timings, etc. We can levergae these details in assigning them the cases via teamwork graph.

1. Admin of property appraiser configures google/microsoft using oauth. Then jira function runs periodically to create a ticket with all details in mail for each case receieved in the time window. (last run, this run). 

2. Once ticket is created rove agent picks it up to create a case doc (linked to JIRA ticket or some doc i dont know based on our skill). Moves this to case doc created.

3. Another trigger then assigns to the on field agent. 

4. The on field agent accepts or rejects. If rejected it goes back to "Case DoC created" status. If this happens thrice, an in office person is alerted. Once accepted, the on field guy does the site visit and collects an dwrites the data. Once done and before leaving the phsycial location of property they have to run "Check and Submit". Some checks run here, might include llm calls/api calls/software checks like calculation. If passed case is moved to "Documents Received" o/w on field agent fixes issues.

5. When case is moved to "Documents Recieved", a report creation agent creates a report based on your firm format, requester format, etc. This is from another skills which we will create and from the knowledge base of past cases.



We require some "Software" walkthroughs to crack some of these steps and still there can be some domain specific things which might be required. 



The goal is to build this part of a single forge app, allow other firms to chose/reject parts of it, and utilize other things. 